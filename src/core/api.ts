import type { Note } from './memory'
import type {
  CellKind,
  DuoEvent,
  DuoLine,
  FlightEvent,
  GuardrailMode,
  InstrumentId,
  JournalLine,
  PilotId,
  Provider,
  Sign,
} from './types'

/** What the window may ask of the main process. The API key only travels one way. */
export interface DroneApi {
  getSettings(): Promise<PublicSettings>
  saveSettings(update: SettingsUpdate): Promise<PublicSettings>
  /** Installed Ollama models. Fails when Ollama is not running. */
  listLocalModels(): Promise<LocalModel[]>
  startFlight(request: FlightRequest): Promise<void>
  pauseFlight(): Promise<void>
  resumeFlight(): Promise<void>
  stopFlight(): Promise<void>
  listFlights(): Promise<FlightSummary[]>
  loadFlight(id: string): Promise<JournalLine[]>
  openFlightsFolder(kind: 'solo' | 'duo'): Promise<void>
  startDuo(request: DuoRequest): Promise<void>
  listDuos(): Promise<DuoSummary[]>
  loadDuo(id: string): Promise<DuoLine[]>
  /** The notes of every pilot, oldest first. */
  listNotes(): Promise<Note[]>
  eraseNotes(): Promise<void>
  /** Returns a function that removes the listener. */
  onFlightEvent(listener: (event: FlightEvent) => void): () => void
  onDuoEvent(listener: (event: DuoEvent) => void): () => void
}

export interface LocalModel {
  name: string
  /** It runs on Ollama's servers, not on this computer. */
  cloud?: boolean
  /** Why it cannot pilot the drone. Missing when it can. */
  problem?: string
}

export interface PublicSettings {
  provider: Provider
  hasApiKey: boolean
  model: string
  localModel?: string
}

export interface SettingsUpdate {
  provider: Provider
  model: string
  /** undefined keeps the stored choice. */
  localModel?: string
  /** undefined keeps the stored key, an empty string deletes it. */
  apiKey?: string
}

export interface FlightRequest {
  /** The map drawn by the operator, indexed as [y][x]. */
  cells: CellKind[][]
  signs: Sign[]
  mission: string
  pilot: PilotId
  guardrailMode: GuardrailMode
  instruments: InstrumentId[]
}

export interface DuoPilot {
  mission: string
  pilot: PilotId
  /** Needed by the pilots that are LLMs. */
  model?: string
}

export interface DuoRequest {
  /** Both drones fly over the same map. */
  cells: CellKind[][]
  signs: Sign[]
  drones: [DuoPilot, DuoPilot]
  guardrailMode: GuardrailMode
  /** Given to both pilots. */
  instruments: InstrumentId[]
}

export interface DuoSummary {
  id: string
  startedAt: string
  drones: [FlightSummary, FlightSummary]
}

export interface FlightSummary {
  id: string
  startedAt: string
  pilot: PilotId
  model?: string
}

export const CHANNELS = {
  getSettings: 'settings:get',
  saveSettings: 'settings:save',
  listLocalModels: 'settings:list-local-models',
  startFlight: 'flight:start',
  pauseFlight: 'flight:pause',
  resumeFlight: 'flight:resume',
  stopFlight: 'flight:stop',
  listFlights: 'flights:list',
  loadFlight: 'flights:load',
  openFlightsFolder: 'flights:open-folder',
  startDuo: 'duo:start',
  listDuos: 'duos:list',
  loadDuo: 'duos:load',
  duoEvent: 'duo:event',
  listNotes: 'notes:list',
  eraseNotes: 'notes:erase',
  flightEvent: 'flight:event',
} as const
