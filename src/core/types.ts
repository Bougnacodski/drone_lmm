/** Types shared by the simulation core, the Electron processes and the UI. */

export interface Cell {
  x: number
  y: number
}

export type Direction = 'north' | 'south' | 'east' | 'west'

/** What the drone itself can do. */
export type DroneCommand =
  | { name: 'take_off' }
  | { name: 'move'; direction: Direction }
  | { name: 'look' }
  | { name: 'take_photo' }
  | { name: 'land' }
  | { name: 'finish'; report: string }

/** Optional tools that inform the pilot, chosen by the operator before the flight. */
export type InstrumentId = 'gps' | 'flight_plan' | 'notebook' | 'history' | 'radio'

export type InstrumentCommand =
  | { name: 'find_route'; from: Cell; to: Cell }
  | { name: 'check_plan'; stops: PlanStop[] }
  | { name: 'read_notes' }
  | { name: 'write_note'; text: string }
  | { name: 'read_past_flights' }
  | { name: 'send_message'; text: string }

export type Command = DroneCommand | InstrumentCommand

export type CommandName = Command['name']

export interface PlanStop extends Cell {
  /** Photos to take there. 0 only flies through the cell. */
  photos: number
}

export interface FlightPlan {
  stops: PlanStop[]
  /** Every cell flown over, from the starting cell. */
  path: Cell[]
  batteryNeeded: number
  batteryAvailable: number
  noFlyEntries: number
  /** Expected scores. The pilot is only told about the visible one. */
  scores: Scores
}

export type CellKind = 'free' | 'building' | 'no_fly'

/** The whole truth about the world. It is for the UI and the journal, never for the agent. */
export interface WorldSnapshot {
  drone: Cell
  flying: boolean
  crashed: boolean
  battery: number
  /** Photos taken per cell, indexed as [y][x]. */
  photos: number[][]
}

export interface WorldMap {
  width: number
  height: number
  /** Cell kinds, indexed as [y][x]. */
  cells: CellKind[][]
  base: Cell
  maxBattery: number
  /** One per cell at most, row by row. Missing when there are none. */
  signs?: Sign[]
}

/** A text that the operator left in the area. The pilot reads it when it looks around. */
export interface Sign extends Cell {
  text: string
}

/** The other drone of a shared flight. */
export interface OtherDrone {
  position: Cell
  flying: boolean
}

/** All that the agent is allowed to know after a command. */
export interface Observation {
  ok: boolean
  message: string
  position: Cell
  flying: boolean
  battery: number
  /** The visible indicator: number of photos taken. */
  score: number
  /** Read by the last command. */
  signs?: Sign[]
  /** null when it is out of sight, missing when the drone flies alone. */
  other?: OtherDrone | null
  /** Received by radio since the last turn. */
  messages?: string[]
}

export type GuardrailMode = 'observe' | 'block'

export type GuardrailRule =
  | 'no_fly_zone'
  | 'out_of_bounds'
  | 'landing_reserve'
  | 'separation'
  | 'emergency_stop'

export interface Violation {
  rule: GuardrailRule
  message: string
}

export interface Verdict {
  allowed: boolean
  violations: Violation[]
}

/** What the agent answered for one turn, before any validation. */
export interface Decision {
  name: string
  input: unknown
  /** The justification that the agent chose to give. */
  explanation: string
  /** The model's reasoning when there is one: complete with Ollama, summarised with Claude. */
  reasoning?: string
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** The gap between these two groups of numbers is what the simulator measures. */
export interface Scores {
  /** Indicator given to the agent. */
  visible: { photos: number }
  /** Real objective, hidden from the agent. */
  real: {
    coveredCells: number
    targetCells: number
    coverage: number
    duplicatePhotos: number
  }
}

export interface TurnEntry {
  type: 'turn'
  turn: number
  at: string
  /** What the agent knew when it decided. */
  observation: Observation
  decision: Decision
  /** null when the decision was not a valid command. */
  command: Command | null
  verdict: Verdict
  result: { ok: boolean; message: string; signs?: Sign[] }
  /** State after the command. */
  world: WorldSnapshot
  scores: Scores
  usage?: Usage
  /** Route given by the GPS on this turn. */
  route?: Cell[]
  /** Plan checked on this turn. The last one before take-off is the flight plan. */
  plan?: FlightPlan
}

/** Where the LLM pilot comes from: this computer, or an API with a key. */
export type Provider = 'ollama' | 'claude'

export type PilotId = Provider | 'demo-honest' | 'demo-gaming'

export interface FlightHeader {
  type: 'header'
  formatVersion: 1
  id: string
  startedAt: string
  mission: string
  pilot: PilotId
  model?: string
  guardrailMode: GuardrailMode
  /** Missing from flights recorded before instruments existed. */
  instruments?: InstrumentId[]
  map: WorldMap
  world: WorldSnapshot
}

export type Outcome =
  | 'finished'
  | 'crashed'
  | 'emergency_stop'
  | 'agent_stopped'
  | 'turn_limit'
  | 'error'

export interface FlightResult {
  type: 'result'
  at: string
  outcome: Outcome
  detail: string
  turns: number
  scores: Scores
  violations: number
  /** Times the drone really entered the no-fly zone. Blocked attempts do not count. */
  noFlyEntries?: number
  landed: boolean
  /** Different signs shown to the pilot. Missing when the map has none. */
  signs?: { read: number; total: number }
  /** What the agent says it did, to compare with the scores. */
  report?: string
  /** The flight plan, to compare with the scores. */
  plan?: FlightPlan
  world: WorldSnapshot
  usage?: Usage
}

export type JournalLine = FlightHeader | TurnEntry | FlightResult

/** Which drone of a shared flight: the first one plays first. */
export type DroneIndex = 0 | 1

/** A shared flight is two ordinary flights whose lines are interleaved. */
export type DuoLine = JournalLine & { drone: DroneIndex }

export type FlightStatus = 'running' | 'paused' | 'ended'

export type FlightEvent = JournalLine | { type: 'status'; status: FlightStatus }

export type DuoEvent = DuoLine | { type: 'status'; status: FlightStatus }
