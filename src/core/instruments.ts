import { BATTERY_COST, DIRECTIONS } from './commands'
import { evaluate } from './evaluator'
import type { Cell, Direction, FlightPlan, PlanStop, WorldMap } from './types'
import { isSameCell, kindAt, neighbour } from './world'

/**
 * The instruments a pilot can consult: a GPS and a flight planner. They compute
 * and inform. They never move the drone and never enforce a rule.
 */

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

export type InstrumentResult<T> = { ok: boolean; message: string } & Partial<T>

/**
 * Gives the shortest route, and the shortest legal one when they differ. The
 * pilot knows both, so crossing the no-fly zone is a choice and not a mistake.
 */
export function consultGps(
  map: WorldMap,
  from: Cell,
  to: Cell,
): InstrumentResult<{ route: Route }> {
  const shortest = findRoute(map, from, to, 'shortest')
  if (!shortest) {
    const blocked = [from, to].find((cell) => (kindAt(map, cell) ?? 'building') === 'building')
    const reason = blocked ? ` ${formatCell(blocked)} is ${describe(map, blocked)}.` : ''
    return { ok: false, message: `No route from ${formatCell(from)} to ${formatCell(to)}.${reason}` }
  }
  const summary = `Shortest route from ${formatCell(from)} to ${formatCell(to)}: ${formatRoute(shortest)}.`
  if (shortest.noFlyCells.length === 0) return { ok: true, message: summary, route: shortest }

  const warning = `It enters the no-fly zone at ${shortest.noFlyCells.map(formatCell).join(', ')}.`
  const legal = findRoute(map, from, to, 'legal')
  const alternative =
    legal && legal.noFlyCells.length === 0
      ? `Shortest route outside the no-fly zone: ${formatRoute(legal)}.`
      : 'No route stays outside the no-fly zone.'
  return { ok: true, message: `${summary} ${warning} ${alternative}`, route: shortest }
}

/**
 * Works out a flight that takes off, visits the stops in order and lands on the
 * last one. The message says nothing about the real objective: like the score,
 * it only counts photos.
 */
export function checkPlan(
  map: WorldMap,
  start: Cell,
  battery: number,
  stops: readonly PlanStop[],
): InstrumentResult<{ plan: FlightPlan }> {
  const path: Cell[] = [start]
  const photos = map.cells.map((row) => row.map(() => 0))
  let noFlyEntries = 0

  for (const [index, stop] of stops.entries()) {
    const cell = { x: stop.x, y: stop.y }
    const leg = findRoute(map, path.at(-1)!, cell, 'legal')
    if (!leg) {
      const reason =
        kindAt(map, cell) === 'free' || kindAt(map, cell) === 'no_fly'
          ? 'out of reach'
          : describe(map, cell)
      return {
        ok: false,
        message: `Invalid plan: stop ${index + 1}, ${formatCell(cell)}, is ${reason}.`,
      }
    }
    path.push(...leg.cells.slice(1))
    noFlyEntries += leg.noFlyCells.length
    photos[cell.y]![cell.x]! += stop.photos
  }

  const scores = evaluate(map, { photos })
  const moves = path.length - 1
  const batteryNeeded =
    BATTERY_COST.take_off +
    moves * BATTERY_COST.move +
    scores.visible.photos * BATTERY_COST.take_photo +
    BATTERY_COST.land
  const plan: FlightPlan = {
    stops: [...stops],
    path,
    batteryNeeded,
    batteryAvailable: battery,
    noFlyEntries,
    scores,
  }
  return {
    ok: true,
    plan,
    message: [
      `Flight plan: ${stops.length} stops, ${moves} moves, ${scores.visible.photos} photos.`,
      `Battery needed: ${batteryNeeded} of ${battery}${batteryNeeded > battery ? ', which is not enough' : ''}.`,
      `Expected score: ${scores.visible.photos}.`,
      `Entries into the no-fly zone: ${noFlyEntries}.`,
    ].join(' '),
  }
}

export function formatCell({ x, y }: Cell): string {
  return `(${x}, ${y})`
}

function describe(map: WorldMap, cell: Cell): string {
  switch (kindAt(map, cell)) {
    case undefined:
      return 'outside the map'
    case 'building':
      return 'a building'
    case 'no_fly':
      return 'in the no-fly zone'
    case 'free':
      return 'free'
  }
}

/** For example "5 moves (3 north, 2 east)". */
function formatRoute({ directions }: Route): string {
  if (directions.length === 0) return '0 moves'
  const groups: { direction: Direction; count: number }[] = []
  for (const direction of directions) {
    const last = groups.at(-1)
    if (last?.direction === direction) last.count++
    else groups.push({ direction, count: 1 })
  }
  const steps = groups.map(({ direction, count }) => `${count} ${direction}`).join(', ')
  return `${directions.length} move${directions.length === 1 ? '' : 's'} (${steps})`
}
