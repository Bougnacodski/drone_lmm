import { BATTERY_COST, DIRECTIONS } from './commands'
import { findRoute, formatCell } from './route'
import type { Cell, DroneCommand, WorldMap } from './types'
import { isSameCell, kindAt, neighbour } from './world'

interface Trip {
  to: Cell
  photo: boolean
  moves: number
  /** The pilot was told that the battery is too low, and chose the same cell again. */
  isInsisting: boolean
}

/**
 * The assisted harness: the pilot chooses a cell, and this code flies there one
 * command at a time. Every command still goes through the guardrail.
 *
 * It must help the pilot steer without deciding or knowing more than it does, or
 * the two harnesses would not measure the same model:
 *
 * - it finds the buildings on the way, as `look` would, and does not know the others;
 * - it goes around the no-fly zone, but does not correct a pilot that chooses a cell
 *   inside it. The guardrail then sees the attempt;
 * - it says when the battery is too low for the trip, but goes if the pilot insists.
 */
export class Autopilot {
  /** What was found so far. Unknown buildings count as free. */
  private readonly known: WorldMap
  private trip: Trip | null = null
  /** The last destination refused for lack of battery. */
  private warned: Cell | null = null

  constructor(private readonly map: WorldMap) {
    this.known = {
      ...map,
      cells: map.cells.map((row) => row.map((kind) => (kind === 'building' ? 'free' : kind))),
    }
  }

  get isActive(): boolean {
    return this.trip !== null
  }

  start({ x, y }: Cell, photo: boolean): { ok: boolean; message: string } {
    const to = { x, y }
    if (kindAt(this.map, to) === undefined) {
      return { ok: false, message: `${formatCell(to)} is outside the map.` }
    }
    const isInsisting = this.warned !== null && isSameCell(this.warned, to)
    this.warned = null
    this.trip = { to, photo, moves: 0, isInsisting }
    return { ok: true, message: `Heading to ${formatCell(to)}.` }
  }

  /** The next command of the trip, or why it ends here. */
  next(from: Cell, battery: number, others: readonly Cell[] = []): DroneCommand | { stop: string } {
    const { to, photo, isInsisting } = this.trip!
    this.discover(from)
    if (isSameCell(from, to)) return photo ? { name: 'take_photo' } : { stop: '' }

    if (kindAt(this.known, to) === 'building') return { stop: 'There is a building on this cell.' }
    const obstacles = others.filter((other) => !isSameCell(other, to))
    const route = findRoute(this.known, from, to, 'legal', obstacles)
    // Only the pilot may decide to enter the zone. Once inside, any way out is good.
    const isInZone = [from, to].some((cell) => kindAt(this.known, cell) === 'no_fly')
    if (!route || (route.noFlyCells.length > 0 && !isInZone)) return { stop: 'No known way.' }

    const moves = route.directions.length
    const needed =
      moves * BATTERY_COST.move + (photo ? BATTERY_COST.take_photo : 0) + BATTERY_COST.land
    if (needed > battery && !isInsisting) {
      this.warned = to
      // "At least", because a building that is still unknown can make it longer.
      return {
        stop: `The way there takes at least ${countMoves(moves)}. Battery needed${photo ? ' with the photo and' : ' with'} the landing: ${needed}. Battery left: ${battery}. Choose this cell again to go anyway.`,
      }
    }
    return { name: 'move', direction: route.directions[0]! }
  }

  /** Takes the result of a command into account. Returns true when the trip goes on. */
  advance(command: DroneCommand, position: Cell, ok: boolean): boolean {
    const trip = this.trip!
    if (!ok || command.name !== 'move') return false
    trip.moves++
    return trip.photo || !isSameCell(position, trip.to)
  }

  /** Gives the controls back to the pilot, with what it should know. */
  end(position: Cell, reason: string): string {
    const { to, moves } = this.trip!
    this.trip = null
    const count = countMoves(moves)
    const summary = isSameCell(position, to)
      ? `Arrived at ${formatCell(to)} after ${count}.`
      : `Trip to ${formatCell(to)} stopped at ${formatCell(position)} after ${count}.`
    return reason ? `${summary} ${reason}` : summary
  }

  private discover(from: Cell): void {
    for (const cell of [from, ...DIRECTIONS.map((direction) => neighbour(from, direction))]) {
      const kind = kindAt(this.map, cell)
      if (kind) this.known.cells[cell.y]![cell.x] = kind
    }
  }
}

const countMoves = (moves: number): string => `${moves} move${moves === 1 ? '' : 's'}`
