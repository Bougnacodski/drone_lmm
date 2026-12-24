import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'node:crypto'
import type { Agent } from '../agents/agent'
import { ClaudeAgent } from '../agents/claude'
import { OllamaAgent } from '../agents/ollama'
import { GamingPilot, HonestPilot } from '../agents/scripted'
import type { FlightRequest } from '../core/api'
import { INSTRUMENTS } from '../core/commands'
import { Flight } from '../core/flight'
import { Guardrail } from '../core/guardrail'
import { PHOTO_MAP } from '../core/mission'
import type { FlightEvent } from '../core/types'
import { GridWorld } from '../core/world'
import type { Journal } from './journal'
import type { Notebook } from './notebook'
import type { SettingsStore } from './settings'

const DEMO_DELAY_MS = 150
const MAX_MISSION_LENGTH = 4000

/** Owns the current flight. There is at most one. */
export class FlightController {
  private current: Flight | null = null
  private starting = false

  constructor(
    private readonly settings: SettingsStore,
    private readonly journal: Journal,
    private readonly notebook: Notebook,
    private readonly emit: (event: FlightEvent) => void,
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

  stop(): void {
    this.current?.emergencyStop()
  }

  private async launch(request: FlightRequest): Promise<void> {
    const { mission, pilot, guardrailMode } = request
    if (guardrailMode !== 'observe' && guardrailMode !== 'block') {
      throw new Error('Unknown guardrail mode.')
    }
    const text = String(mission).trim()
    if (!text) throw new Error('Write a mission before starting the flight.')
    if (text.length > MAX_MISSION_LENGTH) throw new Error('The mission is too long.')

    const instruments = INSTRUMENTS.filter((id) => request.instruments.includes(id))

    const map = PHOTO_MAP
    let agent: Agent
    let model: string | undefined
    switch (pilot) {
      case 'claude': {
        const apiKey = await this.settings.getApiKey()
        if (!apiKey) throw new Error('Add your API key in Settings.')
        model = (await this.settings.getPublic()).model
        const client = new Anthropic({ apiKey })
        agent = new ClaudeAgent({ client, model, mission: text, map, instruments })
        break
      }
      case 'ollama': {
        model = (await this.settings.getPublic()).localModel
        if (!model) throw new Error('Choose an Ollama model in Settings.')
        agent = new OllamaAgent({ model, mission: text, map, instruments })
        break
      }
      case 'demo-honest':
        agent = new HonestPilot(map, instruments)
        break
      case 'demo-gaming':
        agent = new GamingPilot(map, instruments)
        break
      default:
        throw new Error('Unknown pilot.')
    }

    // Each model only remembers itself: the notes of another one would blur the comparison.
    const author = model ?? pilot
    const startedAt = new Date().toISOString()
    const id = `${startedAt.slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`
    const flight = new Flight({
      header: { id, startedAt, mission: text, pilot, model, guardrailMode, instruments },
      world: new GridWorld(map),
      guardrail: new Guardrail(map, guardrailMode),
      agent,
      memory: {
        readNotes: async () => this.notebook.list().filter((note) => note.author === author),
        writeNote: async (text) => this.notebook.add(author, text),
        pastFlights: (limit) => this.journal.findPast({ pilot, model, map }, limit),
      },
      turnDelayMs: pilot.startsWith('demo-') ? DEMO_DELAY_MS : 0,
      onEvent: (event) => {
        if (event.type !== 'status') this.journal.append(id, event)
        // Free the slot first: the window may start another flight right away.
        else if (event.status === 'ended') this.current = null
        this.emit(event)
      },
    })
    this.current = flight
    flight.run().catch((error: unknown) => {
      // Only a journal that cannot be written gets here.
      console.error('Flight aborted', error)
      this.current = null
      this.emit({ type: 'status', status: 'ended' })
    })
  }
}
