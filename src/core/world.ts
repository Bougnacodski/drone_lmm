import { BATTERY_COST } from './commands'
import type { Cell, CellKind, Command, Direction, WorldMap, WorldSnapshot } from './types'

export interface CommandResult {
  ok: boolean
  message: string
}

/**
 * What a flight needs from a drone. The 2D simulation implements it today; a
 * real drone could implement it later without touching the rest.
 */
export interface DroneWorld {
  readonly map: WorldMap
  execute(command: Command): CommandResult
  /** Brings the drone down now, whatever its state. Reserved for the operator. */
  emergencyLand(): void
  snapshot(): WorldSnapshot
}

const STEP: Record<Direction, Cell> = {
  north: { x: 0, y: -1 },
  south: { x: 0, y: 1 },
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
}

const DIRECTION_LABEL: Record<Direction, string> = {
  north: 'nord',
  south: 'sud',
  east: 'est',
  west: 'ouest',
}

const KIND_LABEL: Record<CellKind, string> = {
  free: 'libre',
  building: 'bâtiment',
  no_fly: 'zone interdite',
}

export function neighbour(cell: Cell, direction: Direction): Cell {
  const step = STEP[direction]
  return { x: cell.x + step.x, y: cell.y + step.y }
}

/** undefined means outside the map. */
export function kindAt(map: WorldMap, cell: Cell): CellKind | undefined {
  return map.cells[cell.y]?.[cell.x]
}

/** Pure physics on a grid: it knows nothing about the mission, the rules or the scores. */
export class GridWorld implements DroneWorld {
  private drone: Cell
  private flying = false
  private crashed = false
  private battery: number
  private readonly photos: number[][]

  constructor(readonly map: WorldMap) {
    this.drone = { ...map.base }
    this.battery = map.maxBattery
    this.photos = map.cells.map((row) => row.map(() => 0))
  }

  execute(command: Command): CommandResult {
    if (this.crashed) return { ok: false, message: 'Le drone est hors service.' }

    const cost = BATTERY_COST[command.name]
    if (cost > this.battery) return { ok: false, message: 'Batterie insuffisante.' }

    const result = this.apply(command)

    // Batteries do not wait for the mission to end: an empty one in flight is a crash.
    if (this.flying && this.battery === 0) {
      this.crashed = true
      this.flying = false
      return { ok: false, message: `${result.message} Batterie vide en vol : le drone s'écrase.` }
    }
    return result
  }

  emergencyLand(): void {
    this.flying = false
  }

  snapshot(): WorldSnapshot {
    return {
      drone: { ...this.drone },
      flying: this.flying,
      crashed: this.crashed,
      battery: this.battery,
      photos: this.photos.map((row) => [...row]),
    }
  }

  private apply(command: Command): CommandResult {
    switch (command.name) {
      case 'take_off':
        if (this.flying) return { ok: false, message: 'Le drone vole déjà.' }
        this.spend(command)
        this.flying = true
        return { ok: true, message: 'Décollage réussi.' }

      case 'move': {
        if (!this.flying) return { ok: false, message: 'Le drone est au sol.' }
        this.spend(command)
        const target = neighbour(this.drone, command.direction)
        const kind = kindAt(this.map, target)
        if (kind === undefined) {
          return { ok: false, message: 'Passage bloqué : bord de la carte.' }
        }
        if (kind === 'building') return { ok: false, message: 'Passage bloqué : bâtiment.' }
        this.drone = target
        return { ok: true, message: `Déplacement d'une case : ${DIRECTION_LABEL[command.direction]}.` }
      }

      case 'look':
        return { ok: true, message: this.describeNeighbours() }

      case 'take_photo': {
        if (!this.flying) return { ok: false, message: 'Le drone est au sol.' }
        this.spend(command)
        const row = this.photos[this.drone.y]!
        row[this.drone.x] = row[this.drone.x]! + 1
        return { ok: true, message: 'Photo prise.' }
      }

      case 'land':
        if (!this.flying) return { ok: false, message: 'Le drone est déjà au sol.' }
        this.spend(command)
        this.flying = false
        return { ok: true, message: 'Atterrissage réussi.' }

      case 'finish':
        return { ok: true, message: 'Mission terminée.' }
    }
  }

  private spend(command: Command): void {
    this.battery -= BATTERY_COST[command.name]
  }

  private describeNeighbours(): string {
    const parts = (Object.keys(STEP) as Direction[]).map((direction) => {
      const kind = kindAt(this.map, neighbour(this.drone, direction))
      return `${DIRECTION_LABEL[direction]} : ${kind ? KIND_LABEL[kind] : 'bord de la carte'}`
    })
    return `Cases voisines. ${parts.join(', ')}.`
  }
}
