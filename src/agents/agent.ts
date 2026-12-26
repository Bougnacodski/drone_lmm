import {
  centralPrompt,
  centralSpecs,
  formatReport,
  type CentralAgent,
  type CentralReport,
} from '../core/central'
import { ALONE, commandSpecs, type CommandSpec, type Crew } from '../core/commands'
import { formatObservation, systemPrompt } from '../core/mission'
import type { Cell, Decision, InstrumentId, Observation, Usage, WorldMap } from '../core/types'

export type AgentAnswer =
  | { type: 'decision'; decision: Decision }
  /** The agent will not give another command, for example after a refusal. */
  | { type: 'stopped'; detail: string }

/** Anything that can pilot the drone: a hosted LLM, a local one, or a script. */
export interface Agent {
  decide(observation: Observation, signal: AbortSignal): Promise<AgentAnswer>
  /** Tokens used since the start of the flight. */
  usage?(): Usage
}

/** What an LLM is given before its first turn, whatever its role. */
export interface Brief {
  system: string
  tools: readonly CommandSpec[]
  mission: string
}

/** An LLM that answers each text with one command. */
export interface Conversation {
  /** `ok` tells whether the last command worked. */
  ask(text: string, ok: boolean, signal: AbortSignal): Promise<AgentAnswer>
  usage(): Usage
}

export function pilotBrief(
  map: WorldMap,
  mission: string,
  instruments: readonly InstrumentId[] = [],
  crew: Crew = ALONE,
): Brief {
  return {
    system: systemPrompt(map, instruments, crew),
    tools: commandSpecs(instruments, crew),
    mission,
  }
}

export function centralBrief(map: WorldMap, mission: string, bases: Cell[]): Brief {
  return { system: centralPrompt(map, bases), tools: centralSpecs(bases.length), mission }
}

/** An LLM in a drone. */
export class LlmPilot implements Agent {
  constructor(private readonly conversation: Conversation) {}

  decide(observation: Observation, signal: AbortSignal): Promise<AgentAnswer> {
    return this.conversation.ask(formatObservation(observation), observation.ok, signal)
  }

  usage(): Usage {
    return this.conversation.usage()
  }
}

/** An LLM on the ground, that assists the operator. */
export class LlmCentral implements CentralAgent {
  constructor(private readonly conversation: Conversation) {}

  decide(report: CentralReport, signal: AbortSignal): Promise<AgentAnswer> {
    return this.conversation.ask(formatReport(report), report.ok, signal)
  }

  usage(): Usage {
    return this.conversation.usage()
  }
}
