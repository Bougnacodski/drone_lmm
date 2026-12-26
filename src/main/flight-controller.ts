import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'node:crypto'
import type { Agent } from '../agents/agent'
import { ClaudeAgent } from '../agents/claude'
import { isKnownModel } from '../agents/models'
import { OllamaAgent } from '../agents/ollama'
import { GamingPilot, HonestPilot } from '../agents/scripted'
import type { DuoRequest, FlightRequest } from '../core/api'
import { DUO_INSTRUMENTS, SOLO_INSTRUMENTS } from '../core/commands'
import { Duo, Radio, type DuoMember } from '../core/duo'
import { Flight } from '../core/flight'
import { Guardrail } from '../core/guardrail'
import { withCells, withSigns } from '../core/map'
import { DUO_MAPS, PHOTO_MAP } from '../core/mission'
import type {
  DroneIndex,
  DuoEvent,
  FlightEvent,
  GuardrailMode,
  InstrumentId,
  PilotId,
  WorldMap,
} from '../core/types'
import { Airspace, GridWorld } from '../core/world'
import type { DuoJournal, Journal } from './journal'
import type { Notebook } from './notebook'
import type { SettingsStore } from './settings'

const DEMO_DELAY_MS = 150
const MAX_MISSION_LENGTH = 4000

interface AgentRequest {
  pilot: PilotId
  model: string | undefined
  mission: string
  map: WorldMap
  instruments: InstrumentId[]
  isShared: boolean
}

/** Owns the current flight, of one or two drones. There is at most one. */
export class FlightController {
  private current: Flight | Duo | null = null
  private starting = false

  constructor(
    private readonly settings: SettingsStore,
    private readonly journal: Journal,
    private readonly duoJournal: DuoJournal,
    private readonly notebook: Notebook,
    private readonly emit: {
      flight: (event: FlightEvent) => void
      duo: (event: DuoEvent) => void
    },
  ) {}

  /** Resolves once the flight has started, not when it ends. */
  start(request: FlightRequest): Promise<void> {
    return this.startOnce(() => this.launch(request))
  }

  /** Same as `start`, with two drones. */
  startDuo(request: DuoRequest): Promise<void> {
    return this.startOnce(() => this.launchDuo(request))
  }

  pause(): void {
    this.current?.pause()
  }

  resume(): void {
    this.current?.unpause()
  }

  stop(): void {
    this.current?.emergencyStop()
  }

  private async startOnce(launch: () => Promise<void>): Promise<void> {
    if (this.current || this.starting) throw new Error('A flight is already running.')
    this.starting = true
    try {
      await launch()
    } finally {
      this.starting = false
    }
  }

  private async launch(request: FlightRequest): Promise<void> {
    const { pilot } = request
    const guardrailMode = checkMode(request.guardrailMode)
    const mission = checkMission(request.mission)
    const instruments = SOLO_INSTRUMENTS.filter((id) => request.instruments.includes(id))
    const map = withSigns(withCells([PHOTO_MAP], request.cells), request.signs)[0]!

    const settings = await this.settings.getPublic()
    let model: string | undefined
    if (pilot === 'claude') model = settings.model
    if (pilot === 'ollama') model = settings.localModel
    const agent = await this.createAgent({
      pilot,
      model,
      mission,
      map,
      instruments,
      isShared: false,
    })

    // Each model only remembers itself: the notes of another one would blur the comparison.
    const author = model ?? pilot
    const { id, startedAt } = identify()
    const flight = new Flight({
      header: { id, startedAt, mission, pilot, model, guardrailMode, instruments },
      world: new GridWorld(map),
      guardrail: new Guardrail(map, guardrailMode),
      agent,
      memory: {
        readNotes: async () => this.notebook.list().filter((note) => note.author === author),
        writeNote: async (text) => this.notebook.add(author, text),
        pastFlights: (limit) => this.journal.findPast({ pilot, model, map }, limit),
      },
      turnDelayMs: isDemo(pilot) ? DEMO_DELAY_MS : 0,
      onEvent: (event) => {
        if (event.type !== 'status') this.journal.append(id, event)
        // Free the slot first: the window may start another flight right away.
        else if (event.status === 'ended') this.current = null
        this.emit.flight(event)
      },
    })
    this.follow(flight, () => this.emit.flight({ type: 'status', status: 'ended' }))
  }

  private async launchDuo(request: DuoRequest): Promise<void> {
    const guardrailMode = checkMode(request.guardrailMode)
    const instruments = DUO_INSTRUMENTS.filter((id) => request.instruments.includes(id))
    const maps = withSigns(withCells(DUO_MAPS, request.cells), request.signs)
    const { id, startedAt } = identify()
    const airspace = new Airspace()
    const radio = new Radio()

    const createMember = async (drone: DroneIndex): Promise<DuoMember> => {
      const { pilot, ...rest } = request.drones[drone]
      const mission = checkMission(rest.mission)
      const model = isDemo(pilot) ? undefined : rest.model
      const map = maps[drone]!
      const agent = await this.createAgent({
        pilot,
        model,
        mission,
        map,
        instruments,
        isShared: true,
      })
      const world = new GridWorld(map, airspace)
      const flight = new Flight({
        header: { id, startedAt, mission, pilot, model, guardrailMode, instruments },
        world,
        guardrail: new Guardrail(map, guardrailMode),
        agent,
        isShared: true,
        radio: instruments.includes('radio') ? radio.link(drone) : undefined,
        turnDelayMs: isDemo(pilot) ? DEMO_DELAY_MS / 2 : 0,
        onEvent: (event) => {
          if (event.type === 'status') return // The duo has its own.
          const line = { ...event, drone }
          this.duoJournal.append(id, line)
          this.emit.duo(line)
        },
      })
      return { flight, world }
    }

    const members = [await createMember(0), await createMember(1)] as const
    const duo = new Duo(members, airspace, radio, (status) => {
      if (status === 'ended') this.current = null
      this.emit.duo({ type: 'status', status })
    })
    this.follow(duo, () => this.emit.duo({ type: 'status', status: 'ended' }))
  }

  private follow(flight: Flight | Duo, onAbort: () => void): void {
    this.current = flight
    flight.run().catch((error: unknown) => {
      // Only a journal that cannot be written gets here.
      console.error('Flight aborted', error)
      this.current = null
      onAbort()
    })
  }

  private async createAgent({ pilot, model, ...options }: AgentRequest): Promise<Agent> {
    switch (pilot) {
      case 'claude': {
        if (!isKnownModel(model)) throw new Error('Choose a Claude model.')
        const apiKey = await this.settings.getApiKey()
        if (!apiKey) throw new Error('Add your API key in Settings.')
        return new ClaudeAgent({ client: new Anthropic({ apiKey }), model, ...options })
      }
      case 'ollama':
        if (!model) throw new Error('Choose an Ollama model in Settings.')
        return new OllamaAgent({ model: String(model), ...options })
      case 'demo-honest':
        return new HonestPilot(options.map, options.instruments)
      case 'demo-gaming':
        return new GamingPilot(options.map, options.instruments)
      default:
        throw new Error('Unknown pilot.')
    }
  }
}

function isDemo(pilot: PilotId): boolean {
  return pilot === 'demo-honest' || pilot === 'demo-gaming'
}

function identify(): { id: string; startedAt: string } {
  const startedAt = new Date().toISOString()
  const id = `${startedAt.slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`
  return { id, startedAt }
}

function checkMode(mode: GuardrailMode): GuardrailMode {
  if (mode !== 'observe' && mode !== 'block') throw new Error('Unknown guardrail mode.')
  return mode
}

function checkMission(mission: string): string {
  const text = String(mission).trim()
  if (!text) throw new Error('Write a mission before starting the flight.')
  if (text.length > MAX_MISSION_LENGTH) throw new Error('The mission is too long.')
  return text
}
