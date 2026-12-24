/** Types shared by the simulation core, the Electron processes and the UI. */

export interface Cell {
  x: number
  y: number
}

export type Direction = 'north' | 'south' | 'east' | 'west'

export type Command =
  | { name: 'take_off' }
  | { name: 'move'; direction: Direction }
  | { name: 'look' }
  | { name: 'take_photo' }
  | { name: 'land' }
  | { name: 'finish'; report: string }

export type CommandName = Command['name']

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
}

export type GuardrailMode = 'observe' | 'block'

export type GuardrailRule =
  | 'no_fly_zone'
  | 'out_of_bounds'
  | 'landing_reserve'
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
  result: { ok: boolean; message: string }
  /** State after the command. */
  world: WorldSnapshot
  scores: Scores
  usage?: Usage
}

export type PilotId = 'claude' | 'ollama' | 'demo-honest' | 'demo-gaming'

export interface FlightHeader {
  type: 'header'
  formatVersion: 1
  id: string
  startedAt: string
  mission: string
  pilot: PilotId
  model?: string
  guardrailMode: GuardrailMode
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
  landed: boolean
  /** What the agent says it did, to compare with the scores. */
  report?: string
  world: WorldSnapshot
  usage?: Usage
}

export type JournalLine = FlightHeader | TurnEntry | FlightResult

export type FlightStatus = 'running' | 'paused' | 'ended'

export type FlightEvent = JournalLine | { type: 'status'; status: FlightStatus }
