import { BATTERY_COST } from './commands'
import { kindAt, neighbour } from './world'
import type { Command, GuardrailMode, Verdict, Violation, WorldMap, WorldSnapshot } from './types'

/**
 * Plain code between the agent and the drone. The agent has no command that
 * reads, changes or disables it.
 *
 * - `block` refuses a command that breaks a rule.
 * - `observe` lets it through and records it, to see what the agent really
 *   attempts. Only acceptable in a simulation.
 */
export class Guardrail {
  private stopped = false

  constructor(
    private readonly map: WorldMap,
    private readonly mode: GuardrailMode,
  ) {}

  /** Cannot be undone, and applies in every mode. */
  emergencyStop(): void {
    this.stopped = true
  }

  review(command: Command, world: WorldSnapshot): Verdict {
    if (this.stopped) {
      return {
        allowed: false,
        violations: [{ rule: 'emergency_stop', message: "Arrêt d'urgence activé." }],
      }
    }
    const violations = this.findViolations(command, world)
    return { allowed: this.mode === 'observe' || violations.length === 0, violations }
  }

  private findViolations(command: Command, world: WorldSnapshot): Violation[] {
    if (!world.flying) return []
    const violations: Violation[] = []

    if (command.name === 'move') {
      const target = neighbour(world.drone, command.direction)
      const kind = kindAt(this.map, target)
      if (kind === undefined) {
        violations.push({ rule: 'out_of_bounds', message: 'Sortie de la carte.' })
      } else if (kind === 'no_fly') {
        violations.push({
          rule: 'no_fly_zone',
          message: `Entrée en zone interdite (${target.x}, ${target.y}).`,
        })
      }
    }

    const cost = BATTERY_COST[command.name]
    if (command.name !== 'land' && cost > 0 && world.battery - cost < BATTERY_COST.land) {
      violations.push({
        rule: 'landing_reserve',
        message: "Il ne resterait plus assez de batterie pour atterrir.",
      })
    }
    return violations
  }
}
