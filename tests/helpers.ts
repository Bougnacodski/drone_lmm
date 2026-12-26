import type { Agent, AgentAnswer } from '../src/agents/agent'
import { Flight, type FlightOptions } from '../src/core/flight'
import { Guardrail } from '../src/core/guardrail'
import { parseMap } from '../src/core/mission'
import { Radio } from '../src/core/radio'
import type {
  FlightEvent,
  GuardrailMode,
  Observation,
  TurnEntry,
  WorldMap,
} from '../src/core/types'
import { GridWorld } from '../src/core/world'

/** Base in the south-west, a no-fly cell to its east, a building north-east of it. */
export const SMALL_MAP = parseMap(['.#.', 'BX.'], 10)

export type Step = [name: string, input?: object]

/** Plays a fixed list of commands and remembers what it was told. */
export class ListAgent implements Agent {
  readonly seen: Observation[] = []

  constructor(private readonly steps: Step[]) {}

  async decide(observation: Observation): Promise<AgentAnswer> {
    this.seen.push(observation)
    const step = this.steps.shift()
    if (!step) return { type: 'stopped', detail: 'no more steps' }
    return { type: 'decision', decision: { name: step[0], input: step[1] ?? {}, explanation: '' } }
  }
}

export function createFlight(
  agent: Agent,
  map: WorldMap = SMALL_MAP,
  mode: GuardrailMode = 'observe',
  options: Partial<FlightOptions> = {},
) {
  const events: FlightEvent[] = []
  const world = new GridWorld(map)
  const flight = new Flight({
    header: {
      id: 'test',
      startedAt: '2026-01-01T00:00:00.000Z',
      mission: 'test',
      pilot: 'demo-honest',
      guardrailMode: mode,
    },
    world,
    guardrail: new Guardrail(map, mode),
    agent,
    radio: new Radio(1).link(0),
    onEvent: (event) => events.push(event),
    ...options,
  })
  const turns = (): TurnEntry[] => events.filter((event) => event.type === 'turn')
  return { flight, world, events, turns }
}
