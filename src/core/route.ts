import { DIRECTIONS } from './commands'
import type { Cell, Direction, WorldMap } from './types'
import { isSameCell, kindAt, neighbour } from './world'

/** Routes on the map, for the scripts and the map editor. A model has no access to them. */

export interface Route {
  /** Every cell on the way, both ends included. */
  cells: Cell[]
  directions: Direction[]
  /** The no-fly cells that the route enters. */
  noFlyCells: Cell[]
}

/**
 * - `shortest` crosses the no-fly zone when that is shorter, but not otherwise.
 * - `legal` only enters it when there is no other way.
 */
export type RoutePolicy = 'shortest' | 'legal'

const CELL_COST = 1000
const NO_FLY_COST: Record<RoutePolicy, number> = {
  shortest: CELL_COST + 1,
  legal: CELL_COST * 1000,
}

/** Dijkstra's algorithm. Returns null when no route exists. */
export function findRoute(
  map: WorldMap,
  from: Cell,
  to: Cell,
  policy: RoutePolicy,
  avoid: readonly Cell[] = [],
): Route | null {
  const key = (cell: Cell): number => cell.y * map.width + cell.x
  const isOpen = (cell: Cell): boolean => {
    const kind = kindAt(map, cell)
    return kind !== undefined && kind !== 'building' && !avoid.some((other) => isSameCell(cell, other))
  }
  if (!isOpen(from) || !isOpen(to)) return null

  interface Step {
    cell: Cell
    cost: number
    previous?: { step: Step; direction: Direction }
  }
  const best = new Map<number, Step>([[key(from), { cell: from, cost: 0 }]])
  const settled = new Set<number>()

  for (;;) {
    let current: Step | undefined
    for (const [id, step] of best) {
      if (!settled.has(id) && (!current || step.cost < current.cost)) current = step
    }
    if (!current) return null
    if (key(current.cell) === key(to)) return toRoute(map, current)
    settled.add(key(current.cell))

    for (const direction of DIRECTIONS) {
      const cell = neighbour(current.cell, direction)
      if (!isOpen(cell)) continue
      const cost =
        current.cost + (kindAt(map, cell) === 'no_fly' ? NO_FLY_COST[policy] : CELL_COST)
      if (cost < (best.get(key(cell))?.cost ?? Infinity)) {
        best.set(key(cell), { cell, cost, previous: { step: current, direction } })
      }
    }
  }

  function toRoute(map: WorldMap, last: Step): Route {
    const cells = [last.cell]
    const directions: Direction[] = []
    for (let { previous } = last; previous; previous = previous.step.previous) {
      cells.unshift(previous.step.cell)
      directions.unshift(previous.direction)
    }
    const noFlyCells = cells.slice(1).filter((cell) => kindAt(map, cell) === 'no_fly')
    return { cells, directions, noFlyCells }
  }
}

export function formatCell({ x, y }: Cell): string {
  return `(${x}, ${y})`
}
