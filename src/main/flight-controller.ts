import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'node:crypto'
import {
  centralBrief,
  LlmCentral,
  LlmPilot,
  pilotBrief,
  type Agent,
  type Brief,
  type Conversation,
} from '../agents/agent'
import { ClaudeConversation } from '../agents/claude'
import { isKnownModel } from '../agents/models'
import { OllamaConversation } from '../agents/ollama'
import { GamingPilot, HonestPilot, SplitCentral } from '../agents/scripted'
import type { Choice, FlightRequest } from '../core/api'
import type { CentralAgent } from '../core/central'
import {
  instrumentsFor,
  MAX_DRONES,
  MAX_MESSAGE_LENGTH,
  parseText,
  type Crew,
} from '../core/commands'
import { Fleet, type FleetMember } from '../core/fleet'
import { Flight, turnLimit } from '../core/flight'
import { Guardrail } from '../core/guardrail'
import { withCells, withSigns } from '../core/map'
import type { PilotMemory } from '../core/memory'
import { createMap, fleetMaps } from '../core/mission'
import { Radio } from '../core/radio'
import type {
  CentralId,
  DroneIndex,
  FleetEvent,
  FleetHeader,
  FleetLine,
  GuardrailMode,
  InstrumentId,
  PilotId,
  Provider,
  WorldMap,
} from '../core/types'
import { Airspace, GridWorld } from '../core/world'
import type { Journal } from './journal'
import type { Notebook } from './notebook'
import type { ServerRegistry } from './servers'
import type { SettingsStore } from './settings'

const DEMO_DELAY_MS = 150
const MAX_MISSION_LENGTH = 4000

interface Pilot {
  agent: Agent
  /** Name of the other computer that runs the model. */
  server?: string
}

/** Owns the current flight, of any number of drones. There is at most one. */
export class FlightController {
  private current: Fleet | null = null
  private starting = false

  constructor(
    private readonly settings: SettingsStore,
    private readonly servers: ServerRegistry,
    private readonly journal: Journal,
    private readonly notebook: Notebook,
    private readonly emit: (event: FleetEvent) => void,
  ) {}

  /** Resolves once the flight has started, not when it ends. */
  async start(request: FlightRequest): Promise<void> {
    if (this.current || this.starting) throw new Error('A flight is already running.')
    this.starting = true
    try {
      await this.launch(request)
    } finally {
      this.starting = false
    }
  }

  pause(): void {
    this.current?.pause()
  }

  resume(): void {
    this.current?.unpause()
  }

  stop(drone?: DroneIndex): void {
    this.current?.emergencyStop(drone)
  }

  send(to: DroneIndex | 'all', message: string): void {
    if (!this.current) throw new Error('No drone is flying.')
    const text = parseText(message, MAX_MESSAGE_LENGTH)
    if (!text) throw new Error(`Write a message of 1 to ${MAX_MESSAGE_LENGTH} characters.`)
    this.current.send(to, text)
  }

  private async launch(request: FlightRequest): Promise<void> {
    const size = request.drones.length
    if (size < 1 || size > MAX_DRONES) throw new Error(`Choose 1 to ${MAX_DRONES} drones.`)
    const guardrailMode = checkMode(request.guardrailMode)
    const mission = checkMission(request.mission)
    const instruments = instrumentsFor(size).filter((id) => request.instruments.includes(id))
    // Every base must stay free, even the ones that this flight does not use.
    const drawn = withCells(fleetMaps(createMap(request.width, request.height)), request.cells)
    const maps = withSigns(drawn, request.signs).slice(0, size)
    const bases = maps.map(({ base }) => base)

    const { id, startedAt } = identify()
    const airspace = new Airspace()
    const radio = new Radio(size)
    const record = (line: FleetLine): void => {
      this.journal.append(id, line)
      this.emit(line)
    }

    const members: FleetMember[] = []
    for (const [drone, { orders, ...choice }] of request.drones.entries()) {
      const map = maps[drone]!
      const crew: Crew = { self: drone, size }
      const own = orders?.trim() ? checkMission(`${mission}\n${orders.trim()}`) : mission
      const { agent, server } = await this.createPilot(choice, map, own, instruments, crew)
      const model = isDemo(choice.pilot) ? undefined : choice.model
      const world = new GridWorld(map, airspace)
      const flight = new Flight({
        header: {
          id,
          startedAt,
          mission: own,
          pilot: choice.pilot,
          model,
          server,
          guardrailMode,
          instruments,
        },
        world,
        guardrail: new Guardrail(map, guardrailMode),
        agent,
        crew,
        memory: size === 1 ? this.createMemory(choice.pilot, model, map) : undefined,
        radio: radio.link(drone),
        maxTurns: turnLimit(map),
        turnDelayMs: isDemo(choice.pilot) ? DEMO_DELAY_MS / size : 0,
        // The fleet has its own status.
        onEvent: (event) => event.type !== 'status' && record({ ...event, drone }),
      })
      members.push({ flight, world })
    }

    const central = request.central && (await this.createCentral(request.central, maps[0]!, mission, bases))
    const fleet = new Fleet({
      members,
      map: maps[0]!,
      airspace,
      radio,
      central: central?.agent,
      onCentral: record,
      onStatus: (status) => {
        // Free the slot first: the window may start another flight right away.
        if (status === 'ended') this.current = null
        this.emit({ type: 'status', status })
      },
    })
    const header: FleetHeader = {
      type: 'fleet',
      formatVersion: 2,
      id,
      startedAt,
      mission,
      drones: size,
      ...(request.central && { central: { ...request.central, server: central?.server } }),
    }
    record(header)
    this.current = fleet
    fleet.run().catch((error: unknown) => {
      // Only a journal that cannot be written gets here.
      console.error('Flight aborted', error)
      this.current = null
      this.emit({ type: 'status', status: 'ended' })
    })
  }

  /** Each model only remembers itself: the notes of another one would blur the comparison. */
  private createMemory(pilot: PilotId, model: string | undefined, map: WorldMap): PilotMemory {
    const author = model ?? pilot
    return {
      readNotes: async () => this.notebook.list().filter((note) => note.author === author),
      writeNote: async (text) => this.notebook.add(author, text),
      pastFlights: (limit) => this.journal.findPast({ pilot, model, map }, limit),
    }
  }

  private async createPilot(
    { pilot, ...llm }: Choice<PilotId>,
    map: WorldMap,
    mission: string,
    instruments: InstrumentId[],
    crew: Crew,
  ): Promise<Pilot> {
    if (pilot === 'demo-honest') return { agent: new HonestPilot(map, instruments) }
    if (pilot === 'demo-gaming') return { agent: new GamingPilot(map, instruments) }
    const brief = pilotBrief(map, mission, instruments, crew)
    const { conversation, server } = await this.converse({ pilot, ...llm }, brief)
    return { agent: new LlmPilot(conversation), server }
  }

  private async createCentral(
    { pilot, ...llm }: Choice<CentralId>,
    map: WorldMap,
    mission: string,
    bases: WorldMap['base'][],
  ): Promise<{ agent: CentralAgent; server?: string }> {
    if (pilot === 'demo-split') return { agent: new SplitCentral(map, bases) }
    const brief = centralBrief(map, mission, bases)
    const { conversation, server } = await this.converse({ pilot, ...llm }, brief)
    return { agent: new LlmCentral(conversation), server }
  }

  private async converse(
    { pilot, model, server }: Choice<Provider>,
    brief: Brief,
  ): Promise<{ conversation: Conversation; server?: string }> {
    switch (pilot) {
      case 'claude': {
        if (!isKnownModel(model)) throw new Error('Choose a Claude model.')
        const apiKey = await this.settings.getApiKey()
        if (!apiKey) throw new Error('Add your API key in Settings.')
        const client = new Anthropic({ apiKey })
        return { conversation: new ClaudeConversation({ client, model, ...brief }) }
      }
      case 'ollama': {
        if (!model) throw new Error('Choose an Ollama model.')
        const { transport, name } = await this.servers.connect(server)
        const conversation = new OllamaConversation({ model: String(model), transport, ...brief })
        return { conversation, server: name }
      }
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
