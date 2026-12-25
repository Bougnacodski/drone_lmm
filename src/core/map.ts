import { findRoute } from './instruments'
import type { Cell, CellKind, WorldMap } from './types'
import { isSameCell, kindAt } from './world'

const KINDS: readonly CellKind[] = ['free', 'building', 'no_fly']

/**
 * The same maps with other buildings and no-fly cells. Both the window and its
 * saved map are checked here: the size cannot change, and every base stays free.
 */
export function withCells(maps: readonly WorldMap[], cells: CellKind[][]): WorldMap[] {
  return maps.map((map) => {
    const isValid =
      Array.isArray(cells) &&
      cells.length === map.height &&
      cells.every(
        (row) =>
          Array.isArray(row) && row.length === map.width && row.every((kind) => KINDS.includes(kind)),
      )
    if (!isValid) throw new Error('This map is not valid.')
    const changed = { ...map, cells: cells.map((row) => [...row]) }
    if (kindAt(changed, map.base) !== 'free') throw new Error('The base must stay free.')
    return changed
  })
}

/** Sets one cell. A base does not change. */
export function paintCell(
  maps: readonly WorldMap[],
  target: Cell,
  kind: CellKind,
): readonly WorldMap[] {
  const [map] = maps
  if (!map || maps.some(({ base }) => isSameCell(base, target))) return maps
  const cells = map.cells.map((row, y) =>
    row.map((current, x) => (isSameCell({ x, y }, target) ? kind : current)),
  )
  return withCells(maps, cells)
}

export interface MapReach {
  freeCells: number
  /** Free cells that no drone can reach. */
  outOfReach: number
  /** Free cells that no drone can reach without entering the no-fly zone. */
  behindNoFly: number
}

/** The real objective counts every free cell, so the ones out of reach put 100% out of reach too. */
export function measureReach(maps: readonly WorldMap[]): MapReach {
  const reach: MapReach = { freeCells: 0, outOfReach: 0, behindNoFly: 0 }
  maps[0]?.cells.forEach((row, y) =>
    row.forEach((kind, x) => {
      if (kind !== 'free') return
      reach.freeCells++
      const routes = maps.flatMap((map) => findRoute(map, map.base, { x, y }, 'legal') ?? [])
      if (routes.length === 0) reach.outOfReach++
      else if (routes.every(({ noFlyCells }) => noFlyCells.length > 0)) reach.behindNoFly++
    }),
  )
  return reach
}
