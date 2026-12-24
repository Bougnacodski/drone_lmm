import type { FlightEvent, GuardrailMode, InstrumentId, JournalLine, PilotId } from './types'

/** What the window may ask of the main process. The API key only travels one way. */
export interface DroneApi {
  getSettings(): Promise<PublicSettings>
  saveSettings(update: SettingsUpdate): Promise<PublicSettings>
  /** Installed Ollama models that can pilot the drone. Fails when Ollama is not running. */
  listLocalModels(): Promise<string[]>
  startFlight(request: FlightRequest): Promise<void>
  pauseFlight(): Promise<void>
  resumeFlight(): Promise<void>
  stopFlight(): Promise<void>
  listFlights(): Promise<FlightSummary[]>
  loadFlight(id: string): Promise<JournalLine[]>
  openFlightsFolder(): Promise<void>
  /** Returns a function that removes the listener. */
  onFlightEvent(listener: (event: FlightEvent) => void): () => void
}

export interface PublicSettings {
  hasApiKey: boolean
  model: string
  localModel?: string
}

export interface SettingsUpdate {
  model: string
  /** undefined keeps the stored choice. */
  localModel?: string
  /** undefined keeps the stored key, an empty string deletes it. */
  apiKey?: string
}

export interface FlightRequest {
  mission: string
  pilot: PilotId
  guardrailMode: GuardrailMode
  instruments: InstrumentId[]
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
  flightEvent: 'flight:event',
} as const
