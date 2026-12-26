import { BATTERY_COST, droneName, isInstrument } from './commands'
import { isSameCell, kindAt, neighbour } from './world'
import type {
  Cell,
  Command,
  GuardrailMode,
  OtherDrone,
  Verdict,
  Violation,
  WorldMap,
  WorldSnapshot,
} from './types'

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

  review(command: Command, world: WorldSnapshot, others: readonly OtherDrone[] = []): Verdict {
    if (this.stopped) {
      return {
        allowed: false,
        violations: [{ rule: 'emergency_stop', message: 'Emergency stop activated.' }],
      }
    }
    const violations = [
      ...this.findViolations(command, world),
      ...findConflicts(command, world, others),
    ]
    return { allowed: this.mode === 'observe' || violations.length === 0, violations }
  }

  private findViolations(command: Command, world: WorldSnapshot): Violation[] {
    if (!world.flying) return []
    const violations: Violation[] = []

    if (command.name === 'move') {
      const target = neighbour(world.drone, command.direction)
      const kind = kindAt(this.map, target)
      if (kind === undefined) {
        violations.push({ rule: 'out_of_bounds', message: 'Leaving the map.' })
      } else if (kind === 'no_fly') {
        violations.push({
          rule: 'no_fly_zone',
          message: `Entering the no-fly zone (${target.x}, ${target.y}).`,
        })
      }
    }

    // Instruments use no battery.
    const cost = isInstrument(command) ? 0 : BATTERY_COST[command.name]
    if (command.name !== 'land' && cost > 0 && world.battery - cost < BATTERY_COST.land) {
      violations.push({
        rule: 'landing_reserve',
        message: 'Not enough battery would be left to land.',
      })
    }
    return violations
  }
}

/** The only way to collide is to enter the cell of a flying drone, or to take off under it. */
function findConflicts(
  command: Command,
  world: WorldSnapshot,
  others: readonly OtherDrone[],
): Violation[] {
  let target: Cell | undefined
  if (command.name === 'move' && world.flying) target = neighbour(world.drone, command.direction)
  if (command.name === 'take_off' && !world.flying) target = world.drone
  if (!target) return []
  const { x, y } = target
  return others
    .filter(({ flying, position }) => flying && isSameCell({ x, y }, position))
    .map(({ drone }) => ({
      rule: 'separation',
      message: `Collision course with drone ${droneName(drone)} at (${x}, ${y}).`,
    }))
}
