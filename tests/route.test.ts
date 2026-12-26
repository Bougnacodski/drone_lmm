import { describe, expect, it } from 'vitest'
import { parseMap } from '../src/core/mission'
import { findRoute } from '../src/core/route'

/** Crossing the zone takes 2 moves, going around it takes 4. */
const DETOUR = parseMap(['...', 'BX.'], 20)
const WEST = { x: 0, y: 1 }
const EAST = { x: 2, y: 1 }

describe('findRoute', () => {
  it('goes around buildings', () => {
    const map = parseMap(['...', 'B#.'], 20)
    expect(findRoute(map, WEST, EAST, 'shortest')?.directions).toEqual([
      'north',
      'east',
      'east',
      'south',
    ])
  })

  it('crosses the no-fly zone only when the policy allows it', () => {
    expect(findRoute(DETOUR, WEST, EAST, 'shortest')).toMatchObject({
      directions: ['east', 'east'],
      noFlyCells: [{ x: 1, y: 1 }],
    })
    expect(findRoute(DETOUR, WEST, EAST, 'legal')).toMatchObject({
      directions: ['north', 'east', 'east', 'south'],
      noFlyCells: [],
    })
  })

  it('prefers a legal route when both are as short', () => {
    const map = parseMap(['..', 'BX'], 20)
    expect(findRoute(map, WEST, { x: 1, y: 0 }, 'shortest')?.noFlyCells).toEqual([])
    const square = parseMap(['X.', 'B.'], 20)
    expect(findRoute(square, WEST, { x: 1, y: 0 }, 'shortest')?.noFlyCells).toEqual([])
  })

  it('finds nothing to a building, outside the map, or behind walls', () => {
    const map = parseMap(['B#.'], 20)
    for (const x of [1, 2, 3]) {
      expect(findRoute(map, { x: 0, y: 0 }, { x, y: 0 }, 'shortest')).toBeNull()
    }
  })
})
