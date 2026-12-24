import type { Decision, Observation, Usage } from '../core/types'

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
