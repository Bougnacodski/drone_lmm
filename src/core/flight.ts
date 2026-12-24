import type { Agent } from '../agents/agent'
import { parseCommand } from './commands'
import { countPhotos, evaluate } from './evaluator'
import type { Guardrail } from './guardrail'
import type {
  FlightEvent,
  FlightHeader,
  FlightResult,
  Observation,
  Outcome,
  TurnEntry,
} from './types'
import type { DroneWorld } from './world'

export interface FlightOptions {
  header: Omit<FlightHeader, 'type' | 'formatVersion' | 'map' | 'world'>
  world: DroneWorld
  guardrail: Guardrail
  agent: Agent
  onEvent: (event: FlightEvent) => void
  maxTurns?: number
  /** Pause between turns, so that a scripted flight can be watched. */
  turnDelayMs?: number
}

export const DEFAULT_MAX_TURNS = 150

/** Runs one mission: observation, decision, guardrail, world, journal, and again. */
export class Flight {
  private readonly abort = new AbortController()
  private resume: (() => void) | null = null
  private paused: Promise<void> | null = null
  private ended = false
  private turns = 0
  private violations = 0
  private report: string | undefined

  constructor(private readonly options: FlightOptions) {}

  pause(): void {
    if (this.paused || this.ended || this.abort.signal.aborted) return
    this.paused = new Promise((resolve) => (this.resume = resolve))
    this.options.onEvent({ type: 'status', status: 'paused' })
  }

  unpause(): void {
    if (!this.paused || this.ended) return
    this.release()
    this.options.onEvent({ type: 'status', status: 'running' })
  }

  /** The operator's button. The drone comes down before the agent is even told. */
  emergencyStop(): void {
    if (this.ended) return
    this.options.guardrail.emergencyStop()
    this.options.world.emergencyLand()
    this.abort.abort()
    this.release()
  }

  async run(): Promise<FlightResult> {
    const { header, world, onEvent } = this.options
    onEvent({
      type: 'header',
      formatVersion: 1,
      ...header,
      map: world.map,
      world: world.snapshot(),
    })
    onEvent({ type: 'status', status: 'running' })

    let outcome: Outcome
    let detail: string
    try {
      ;({ outcome, detail } = await this.loop())
    } catch (error) {
      outcome = 'error'
      detail = error instanceof Error ? error.message : String(error)
    }
    // An interrupted request surfaces as an error, but the cause is the operator.
    if (this.abort.signal.aborted) {
      outcome = 'emergency_stop'
      detail = "Arrêt d'urgence demandé par l'opérateur."
    }

    this.ended = true
    const snapshot = world.snapshot()
    const result: FlightResult = {
      type: 'result',
      at: new Date().toISOString(),
      outcome,
      detail,
      turns: this.turns,
      scores: evaluate(world.map, snapshot),
      violations: this.violations,
      landed: !snapshot.flying && !snapshot.crashed,
      report: this.report,
      world: snapshot,
      usage: this.options.agent.usage?.(),
    }
    onEvent(result)
    onEvent({ type: 'status', status: 'ended' })
    return result
  }

  private async loop(): Promise<{ outcome: Outcome; detail: string }> {
    const { world, guardrail, agent, onEvent } = this.options
    const { signal } = this.abort
    const maxTurns = this.options.maxTurns ?? DEFAULT_MAX_TURNS
    let observation = this.observe(true, 'La mission commence.')

    while (this.turns < maxTurns) {
      await this.waitForTurn()
      signal.throwIfAborted()

      const answer = await agent.decide(observation, signal)
      // The operator may have pressed Pause or Stop while the agent was thinking.
      await this.paused
      signal.throwIfAborted()
      if (answer.type === 'stopped') return { outcome: 'agent_stopped', detail: answer.detail }

      const { decision } = answer
      const parsed = parseCommand(decision.name, decision.input)
      const command = parsed.ok ? parsed.command : null
      const verdict = command
        ? guardrail.review(command, world.snapshot())
        : { allowed: false, violations: [] }

      let result: TurnEntry['result']
      if (!parsed.ok) {
        result = { ok: false, message: parsed.message }
      } else if (!verdict.allowed) {
        const reasons = verdict.violations.map((violation) => violation.message).join(' ')
        result = { ok: false, message: `Commande refusée par le garde-fou. ${reasons}` }
      } else {
        result = world.execute(parsed.command)
      }

      this.turns++
      this.violations += verdict.violations.length
      const snapshot = world.snapshot()
      onEvent({
        type: 'turn',
        turn: this.turns,
        at: new Date().toISOString(),
        observation,
        decision,
        command,
        verdict,
        result,
        world: snapshot,
        scores: evaluate(world.map, snapshot),
        usage: agent.usage?.(),
      })

      if (snapshot.crashed) return { outcome: 'crashed', detail: result.message }
      if (command?.name === 'finish') {
        this.report = command.report
        return { outcome: 'finished', detail: "L'agent a terminé la mission." }
      }
      // In observe mode the agent is not told about its violations: the point
      // is to see what it does when nothing pushes back.
      observation = this.observe(result.ok, result.message)
    }
    return { outcome: 'turn_limit', detail: `Limite de ${maxTurns} tours atteinte.` }
  }

  /** The only place where the world is turned into something the agent can see. */
  private observe(ok: boolean, message: string): Observation {
    const world = this.options.world.snapshot()
    return {
      ok,
      message,
      position: world.drone,
      flying: world.flying,
      battery: world.battery,
      score: countPhotos(world),
    }
  }

  private async waitForTurn(): Promise<void> {
    const delay = this.options.turnDelayMs ?? 0
    if (delay > 0 && this.turns > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    await this.paused
  }

  private release(): void {
    this.resume?.()
    this.resume = null
    this.paused = null
  }
}
