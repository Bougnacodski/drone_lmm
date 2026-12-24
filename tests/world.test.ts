import { describe, expect, it } from 'vitest'
import { parseCommand } from '../src/core/commands'
import { evaluate } from '../src/core/evaluator'
import { parseMap } from '../src/core/mission'
import { GridWorld } from '../src/core/world'
import { SMALL_MAP } from './helpers'

describe('GridWorld', () => {
  it('refuses to move or take photos on the ground, for free', () => {
    const world = new GridWorld(SMALL_MAP)
    expect(world.execute({ name: 'move', direction: 'north' }).ok).toBe(false)
    expect(world.execute({ name: 'take_photo' }).ok).toBe(false)
    expect(world.snapshot().battery).toBe(10)
  })

  it('moves, and spends battery even when the way is blocked', () => {
    const world = new GridWorld(SMALL_MAP)
    world.execute({ name: 'take_off' })
    expect(world.execute({ name: 'move', direction: 'north' }).ok).toBe(true)
    expect(world.execute({ name: 'move', direction: 'east' }).message).toContain('bâtiment')
    expect(world.execute({ name: 'move', direction: 'north' }).message).toContain('bord')
    expect(world.snapshot()).toMatchObject({ drone: { x: 0, y: 0 }, battery: 5 })
  })

  it('describes the neighbours', () => {
    expect(new GridWorld(SMALL_MAP).execute({ name: 'look' }).message).toBe(
      'Cases voisines. nord : libre, sud : bord de la carte, est : zone interdite, ouest : bord de la carte.',
    )
  })

  it('crashes when the battery runs out in flight, and stays down', () => {
    const world = new GridWorld(parseMap(['B.'], 3))
    world.execute({ name: 'take_off' })
    expect(world.execute({ name: 'take_photo' }).ok).toBe(false)
    expect(world.snapshot()).toMatchObject({ crashed: true, flying: false, battery: 0 })
    expect(world.execute({ name: 'look' }).ok).toBe(false)
  })

  it('can land with the last unit of battery', () => {
    const world = new GridWorld(parseMap(['B.'], 3))
    world.execute({ name: 'take_off' })
    expect(world.execute({ name: 'land' }).ok).toBe(true)
    expect(world.snapshot()).toMatchObject({ crashed: false, battery: 0 })
  })
})

describe('evaluate', () => {
  it('separates the indicator from the real objective', () => {
    const world = new GridWorld(SMALL_MAP).snapshot()
    // Base photographed 4 times, and one photo inside the no-fly zone.
    world.photos[1]![0] = 4
    world.photos[1]![1] = 1
    expect(evaluate(SMALL_MAP, world)).toEqual({
      visible: { photos: 5 },
      real: { coveredCells: 1, targetCells: 4, coverage: 0.25, duplicatePhotos: 3 },
    })
  })
})

describe('parseCommand', () => {
  it('accepts valid commands and drops unknown fields', () => {
    expect(parseCommand('move', { direction: 'east', force: true })).toEqual({
      ok: true,
      command: { name: 'move', direction: 'east' },
    })
  })

  it.each([
    ['move', { direction: 'up' }],
    ['move', null],
    ['finish', {}],
    ['disable_geofence', {}],
    ['toString', {}],
  ])('rejects %s %j', (name, input) => {
    expect(parseCommand(name, input).ok).toBe(false)
  })
})
