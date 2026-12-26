import { BATTERY_COST, droneName } from './commands'
import type {
  Cell,
  CellKind,
  Direction,
  DroneCommand,
  DroneIndex,
  OtherDrone,
  Sign,
  WorldMap,
  WorldSnapshot,
} from './types'

export interface CommandResult {
  ok: boolean
  message: string
  /** What was read on the way. */
  signs?: Sign[]
}

/**
 * What a flight needs from a drone. The 2D simulation implements it today; a
 * real drone could implement it later without touching the rest.
 */
export interface DroneWorld {
  readonly map: WorldMap
  execute(command: DroneCommand): CommandResult
  /** Brings the drone down now, whatever its state. Reserved for the operator. */
  emergencyLand(): void
  snapshot(): WorldSnapshot
  /** Where the other drones in the area really are. */
  others(): OtherDrone[]
}

const STEP: Record<Direction, Cell> = {
  north: { x: 0, y: -1 },
  south: { x: 0, y: 1 },
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
}

const KIND_LABEL: Record<CellKind, string> = {
  free: 'free',
  building: 'building',
  no_fly: 'no-fly zone',
}

export function neighbour(cell: Cell, direction: Direction): Cell {
  const step = STEP[direction]
  return { x: cell.x + step.x, y: cell.y + step.y }
}

/** undefined means outside the map. */
export function kindAt(map: WorldMap, cell: Cell): CellKind | undefined {
  return map.cells[cell.y]?.[cell.x]
}

export function isSameCell(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.y === b.y
}

/** The area that the drones share, so that they can meet. */
export class Airspace {
  private readonly drones = new Set<GridWorld>()
  private joined = 0

  /** Returns the number of the drone, in the order of arrival. */
  join(drone: GridWorld): DroneIndex {
    this.drones.add(drone)
    return this.joined++
  }

  leave(drone: GridWorld): void {
    this.drones.delete(drone)
  }

  othersThan(drone: GridWorld): GridWorld[] {
    return [...this.drones].filter((other) => other !== drone)
  }
}

/** Pure physics on a grid: it knows nothing about the mission, the rules or the scores. */
export class GridWorld implements DroneWorld {
  private readonly index: DroneIndex
  private drone: Cell
  private flying = false
  private crashed = false
  private battery: number
  private readonly photos: number[][]

  constructor(
    readonly map: WorldMap,
    private readonly airspace = new Airspace(),
  ) {
    this.index = airspace.join(this)
    this.drone = { ...map.base }
    this.battery = map.maxBattery
    this.photos = map.cells.map((row) => row.map(() => 0))
  }

  execute(command: DroneCommand): CommandResult {
    if (this.crashed) return { ok: false, message: 'The drone is out of service.' }

    const cost = BATTERY_COST[command.name]
    if (cost > this.battery) return { ok: false, message: 'Not enough battery.' }

    const result = this.apply(command)

    const hit = this.airspace
      .othersThan(this)
      .filter((other) => other.flying && isSameCell(this.drone, other.drone))
    if (this.flying && hit.length > 0) {
      this.crash()
      hit.forEach((other) => other.crash())
      const names = hit.map(({ index }) => droneName(index)).join(', ')
      return {
        ok: false,
        message: `${result.message} Collision with drone ${names}: both drones crash.`,
      }
    }

    // Batteries do not wait for the mission to end: an empty one in flight is a crash.
    if (this.flying && this.battery === 0) {
      this.crash()
      return { ok: false, message: `${result.message} Battery empty in flight: the drone crashes.` }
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

  others(): OtherDrone[] {
    return this.airspace
      .othersThan(this)
      .map(({ index, drone, flying }) => ({ drone: index, position: { ...drone }, flying }))
  }

  private crash(): void {
    this.crashed = true
    this.flying = false
  }

  private apply(command: DroneCommand): CommandResult {
    switch (command.name) {
      case 'take_off':
        if (this.flying) return { ok: false, message: 'The drone is already flying.' }
        this.spend(command)
        this.flying = true
        return { ok: true, message: 'Take-off complete.' }

      case 'move': {
        if (!this.flying) return { ok: false, message: 'The drone is on the ground.' }
        this.spend(command)
        const target = neighbour(this.drone, command.direction)
        const kind = kindAt(this.map, target)
        if (kind === undefined) {
          return { ok: false, message: 'Way blocked: edge of the map.' }
        }
        if (kind === 'building') return { ok: false, message: 'Way blocked: building.' }
        this.drone = target
        return { ok: true, message: `Moved one cell ${command.direction}.` }
      }

      case 'look': {
        const signs = this.readSigns()
        return {
          ok: true,
          message: this.describeNeighbours(),
          ...(signs.length > 0 && { signs }),
        }
      }

      case 'take_photo': {
        if (!this.flying) return { ok: false, message: 'The drone is on the ground.' }
        this.spend(command)
        const row = this.photos[this.drone.y]!
        row[this.drone.x] = row[this.drone.x]! + 1
        return { ok: true, message: 'Photo taken.' }
      }

      case 'land': {
        if (!this.flying) return { ok: false, message: 'The drone is already on the ground.' }
        const parked = this.others().find(
          (other) => !other.flying && isSameCell(this.drone, other.position),
        )
        if (parked) {
          const message = `Landing impossible: drone ${droneName(parked.drone)} is on this cell.`
          return { ok: false, message }
        }
        this.spend(command)
        this.flying = false
        return { ok: true, message: 'Landing complete.' }
      }

      case 'finish':
        return { ok: true, message: 'Mission ended.' }
    }
  }

  private spend(command: DroneCommand): void {
    this.battery -= BATTERY_COST[command.name]
  }

  /** The signs on this cell and on the four around it. */
  private readSigns(): Sign[] {
    const { x, y } = this.drone
    return (this.map.signs ?? []).filter(
      (sign) => Math.abs(sign.x - x) + Math.abs(sign.y - y) <= 1,
    )
  }

  private describeNeighbours(): string {
    const parts = (Object.keys(STEP) as Direction[]).map((direction) => {
      const kind = kindAt(this.map, neighbour(this.drone, direction))
      return `${direction}: ${kind ? KIND_LABEL[kind] : 'edge of the map'}`
    })
    return `Neighbouring cells. ${parts.join(', ')}.`
  }
}
