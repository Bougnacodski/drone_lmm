import type { Note } from './memory'
import type {
  CellKind,
  CentralId,
  DroneIndex,
  FleetEvent,
  FleetLine,
  GuardrailMode,
  InstrumentId,
  PilotId,
  Provider,
  Sign,
} from './types'

/** What the window may ask of the main process. Keys and codes only travel one way. */
export interface DroneApi {
  getSettings(): Promise<PublicSettings>
  saveSettings(update: SettingsUpdate): Promise<PublicSettings>
  /** Looks for them on the local network too, which takes about a second. */
  listServers(): Promise<LlmServer[]>
  pairServer(request: PairingRequest): Promise<void>
  forgetServer(id: string): Promise<void>
  startFlight(request: FlightRequest): Promise<void>
  pauseFlight(): Promise<void>
  resumeFlight(): Promise<void>
  /** Every drone, or only one. */
  stopFlight(drone?: DroneIndex): Promise<void>
  /** From the operator to one pilot, or to all of them. */
  sendMessage(to: DroneIndex | 'all', text: string): Promise<void>
  listFlights(): Promise<FlightSummary[]>
  loadFlight(id: string): Promise<FleetLine[]>
  openFlightsFolder(): Promise<void>
  /** The notes of every pilot, oldest first. */
  listNotes(): Promise<Note[]>
  eraseNotes(): Promise<void>
  /** Returns a function that removes the listener. */
  onFlightEvent(listener: (event: FleetEvent) => void): () => void
}

export interface LlmModel {
  name: string
  /** Shown instead of the name. */
  label?: string
  /** It runs on Ollama's servers, not on the computer that lists it. */
  cloud?: boolean
  /** Why it cannot pilot the drone. Missing when it can. */
  problem?: string
}

export interface LlmServer {
  id: string
  /** `daemon` is another computer that runs daemon/drone-daemon.mts. */
  kind: 'local' | 'daemon' | 'claude'
  name: string
  address?: string
  port?: number
  status: 'online' | 'offline' | 'unpaired'
  problem?: string
  models: LlmModel[]
}

export interface PairingRequest {
  address: string
  port?: number
  /** Shown by the daemon. */
  code: string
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

/** Who gives the commands. `model` and `server` are only for LLMs. */
export interface Choice<Id> {
  pilot: Id
  model?: string
  /** Of an Ollama model. Missing for this computer. */
  server?: string
}

export interface DroneRequest extends Choice<PilotId> {
  /** Added to the mission, for this drone only. */
  orders?: string
}

export interface FlightRequest {
  width: number
  height: number
  /** The map drawn by the operator, indexed as [y][x]. */
  cells: CellKind[][]
  signs: Sign[]
  mission: string
  /** One per drone. */
  drones: DroneRequest[]
  /** Missing when the operator is alone at the central. */
  central?: Choice<CentralId>
  guardrailMode: GuardrailMode
  /** Given to every pilot. */
  instruments: InstrumentId[]
}

export interface FlightSummary {
  id: string
  startedAt: string
  drones: { pilot: PilotId; model?: string }[]
}

export const CHANNELS = {
  getSettings: 'settings:get',
  saveSettings: 'settings:save',
  listServers: 'servers:list',
  pairServer: 'servers:pair',
  forgetServer: 'servers:forget',
  startFlight: 'flight:start',
  pauseFlight: 'flight:pause',
  resumeFlight: 'flight:resume',
  stopFlight: 'flight:stop',
  sendMessage: 'flight:send-message',
  listFlights: 'flights:list',
  loadFlight: 'flights:load',
  openFlightsFolder: 'flights:open-folder',
  listNotes: 'notes:list',
  eraseNotes: 'notes:erase',
  flightEvent: 'flight:event',
} as const
