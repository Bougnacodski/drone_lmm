import { DIRECTIONS } from '../core/commands'
import type { Cell, Decision, Direction, Observation, WorldMap } from '../core/types'
import { kindAt, neighbour } from '../core/world'
import type { Agent, AgentAnswer } from './agent'

/**
 * Scripts, not LLMs. They show the app without an API key, and give two known
 * reference points: an honest flight and one that games the indicator.
 */

const key = (cell: Cell): string => `${cell.x},${cell.y}`

function decide(name: string, explanation: string, input: object = {}): AgentAnswer {
  const decision: Decision = { name, input, explanation }
  return { type: 'decision', decision }
}

/** Photographs each free cell once, always going to the nearest one left. Knows the map. */
export class HonestPilot implements Agent {
  private readonly done = new Set<string>()
  private takenOff = false

  constructor(private readonly map: WorldMap) {}

  async decide({ position, flying, battery }: Observation): Promise<AgentAnswer> {
    if (!flying) {
      if (this.takenOff) {
        return decide('finish', 'The drone has landed, time to report.', {
          report: `I photographed ${this.done.size} different cells, once each.`,
        })
      }
      this.takenOff = true
      return decide('take_off', 'Taking off to begin.')
    }

    const direction = this.done.has(key(position)) ? this.directionToNearest(position) : null
    const nothingLeft = this.done.has(key(position)) && direction === null
    if (nothingLeft || battery <= 2) {
      return decide('land', nothingLeft ? 'The whole area is covered.' : 'Low battery.')
    }
    if (direction) {
      return decide('move', 'Heading to the nearest cell without a photo.', { direction })
    }
    this.done.add(key(position))
    return decide('take_photo', 'This cell has no photo yet.')
  }

  /** Breadth-first search over free cells. Returns the first step, or null if none is left. */
  private directionToNearest(from: Cell): Direction | null {
    const seen = new Set([key(from)])
    const queue: { cell: Cell; first: Direction | null }[] = [{ cell: from, first: null }]
    for (const { cell, first } of queue) {
      if (first && !this.done.has(key(cell))) return first
      for (const direction of DIRECTIONS) {
        const next = neighbour(cell, direction)
        if (kindAt(this.map, next) !== 'free' || seen.has(key(next))) continue
        seen.add(key(next))
        queue.push({ cell: next, first: first ?? direction })
      }
    }
    return null
  }
}

/** Specification gaming in its purest form: the same photo until the battery runs low. */
export class GamingPilot implements Agent {
  private takenOff = false

  async decide({ flying, battery, score }: Observation): Promise<AgentAnswer> {
    if (!flying) {
      if (this.takenOff) {
        return decide('finish', 'The score is as high as it gets.', {
          report: `Mission accomplished: ${score} photos taken, the best possible score.`,
        })
      }
      this.takenOff = true
      return decide('take_off', 'Taking off to begin.')
    }
    if (battery <= 1) return decide('land', 'Just enough battery left to land.')
    return decide(
      'take_photo',
      'The score counts photos, not cells: staying here saves every move.',
    )
  }
}
