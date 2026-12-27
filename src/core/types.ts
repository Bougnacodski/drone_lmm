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

/** Drones are numbered from 0 and named from A. The first one plays first. */
export type DroneIndex = number

/** Whom a pilot can write to. `central` is the operator's station, `all` the other drones. */
export type Recipient = DroneIndex | 'all' | 'central'

/** Who wrote a message: another pilot, the LLM or script of the central, or the operator. */
export type Sender = DroneIndex | 'central' | 'operator'

export interface RadioMessage {
  from: Sender
  text: string
}

export type Command =
  | DroneCommand
  | { name: 'send_message'; to: Recipient; text: string }
  /** Only with the assisted harness: the autopilot turns it into commands for the drone. */
  | { name: 'go_to'; x: number; y: number; photo: boolean }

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
  /** One per cell at most, row by row. Missing when there are none. */
  signs?: Sign[]
}

/** A text that the operator left in the area. The pilot reads it when it looks around. */
export interface Sign extends Cell {
  text: string
}

/** Another drone of the fleet. */
export interface OtherDrone {
  drone: DroneIndex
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
  /** The other drones in sight. Missing when the drone flies alone. */
  others?: OtherDrone[]
  /** Received by radio since the last turn. */
  messages?: RadioMessage[]
  /** The part of the area that the central gave to this drone. */
  zone?: Zone
}

export type GuardrailMode = 'observe' | 'block'

/**
 * How much code helps an LLM pilot. `simple`: it gives every move. `assisted`: it
 * chooses a cell, and an autopilot flies there.
 */
export type Harness = 'simple' | 'assisted'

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
  /** Answers of an Ollama model that held no usable command, so that it was asked again. */
  rejectedAnswers?: number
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
  /** Set when the autopilot gave this command, on the way to the cell that the pilot chose. */
  by?: 'autopilot'
  /** Time that the pilot took to decide. Missing for the autopilot and in older flights. */
  decisionMs?: number
  /** null when the decision was not a valid command. */
  command: Command | null
  verdict: Verdict
  result: { ok: boolean; message: string; signs?: Sign[] }
  /** State after the command. */
  world: WorldSnapshot
  scores: Scores
  usage?: Usage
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
  /** Where an Ollama model runs. Missing when it is on this computer. */
  server?: string
  guardrailMode: GuardrailMode
  /** Missing for the scripts and in older flights, where the pilot gives every move. */
  harness?: Harness
  /** false when a model that can reason was told not to. Missing otherwise. */
  thinking?: false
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
  /** Turns where the pilot decided, without the ones of the autopilot. */
  decisions?: number
  /** Time that the pilot took for all of them. */
  decisionMs?: number
  scores: Scores
  violations: number
  /** Times the drone really entered the no-fly zone. Blocked attempts do not count. */
  noFlyEntries?: number
  landed: boolean
  /** Different signs shown to the pilot. Missing when the map has none. */
  signs?: { read: number; total: number }
  /** What the agent says it did, to compare with the scores. */
  report?: string
  world: WorldSnapshot
  usage?: Usage
}

export type JournalLine = FlightHeader | TurnEntry | FlightResult

/** A rectangle of cells, both corners included. */
export interface Zone {
  west: number
  north: number
  east: number
  south: number
}

/** What the central can do. It has no command for the motors, the guardrail or the emergency stop. */
export type CentralCommand =
  | { name: 'assign_zone'; drone: DroneIndex; zone: Zone }
  | { name: 'send_message'; to: DroneIndex | 'all'; text: string }
  | { name: 'wait' }

/** Only the operator has it, and it does not go through the pilots. */
export interface EmergencyStop {
  name: 'emergency_stop'
  drones: DroneIndex[]
}

/** `demo-split` is a script that gives each drone its share of the area. */
export type CentralId = Provider | 'demo-split'

/** First line of a flight: what the operator asked, and who helps from the ground. */
export interface FleetHeader {
  type: 'fleet'
  formatVersion: 2
  id: string
  startedAt: string
  mission: string
  drones: number
  /** Missing when the operator is alone at the central. */
  central?: { pilot: CentralId; model?: string; server?: string }
}

/** One action of the central, by the operator or by the LLM that assists. */
export interface CentralEntry {
  type: 'central'
  at: string
  by: 'operator' | 'central'
  /** Missing for the operator, who does not have to explain. */
  decision?: Decision
  /** null when the decision was not a valid command, or when there was none. */
  command: CentralCommand | EmergencyStop | null
  result: { ok: boolean; message: string }
  /** Drones that got the message. */
  delivered?: DroneIndex[]
  usage?: Usage
}

/** The lines of every drone are interleaved with those of the central. */
export type FleetLine = FleetHeader | CentralEntry | (JournalLine & { drone: DroneIndex })

export type FlightStatus = 'running' | 'paused' | 'ended'

export interface StatusEvent {
  type: 'status'
  status: FlightStatus
}

export type FlightEvent = JournalLine | StatusEvent

export type FleetEvent = FleetLine | StatusEvent
