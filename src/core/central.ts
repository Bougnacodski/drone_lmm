import type { AgentAnswer } from '../agents/agent'
import {
  badText,
  droneName,
  MAX_MESSAGE_LENGTH,
  parseDrone,
  parseInteger,
  parseText,
  toFields,
  type CommandSpec,
} from './commands'
import { formatZone } from './mission'
import type { CentralCommand, DroneIndex, Usage, WorldMap, WorldSnapshot, Zone } from './types'

/** Rounds between two reviews. A round is one turn of each drone. */
export const REVIEW_INTERVAL = 10

export interface DroneReport {
  drone: DroneIndex
  world: WorldSnapshot
  isOver: boolean
  zone?: Zone
}

/**
 * All that the central is told. Only measurements: a text written by a pilot, or
 * copied from a sign, could carry an instruction from one drone to the whole fleet.
 */
export interface CentralReport {
  /** Result of its last command. */
  ok: boolean
  message: string
  /** Turns played by each drone so far. */
  round: number
  drones: DroneReport[]
}

/** Helps the operator from the ground: a hosted LLM, a local one, or a script. */
export interface CentralAgent {
  decide(report: CentralReport, signal: AbortSignal): Promise<AgentAnswer>
  usage?(): Usage
}

export function centralSpecs(fleetSize: number): CommandSpec[] {
  const names = Array.from({ length: fleetSize }, (_, drone) => droneName(drone))
  const edge = (text: string) => ({ type: 'integer', description: text })
  return [
    {
      name: 'assign_zone',
      description:
        'Give a drone its share of the area, a rectangle of cells. It replaces the zone that the drone had.',
      parameters: {
        drone: { type: 'string', enum: names, description: 'The drone.' },
        west: edge('Smallest x of the zone.'),
        north: edge('Smallest y of the zone.'),
        east: edge('Largest x of the zone.'),
        south: edge('Largest y of the zone.'),
      },
    },
    {
      name: 'send_message',
      description: 'Write to the pilot of one drone, or of all of them. They read it on their next turn.',
      parameters: {
        to: { type: 'string', enum: [...names, 'all'], description: 'The drone, or all.' },
        text: {
          type: 'string',
          description: `The message, ${MAX_MESSAGE_LENGTH} characters at most.`,
        },
      },
    },
    {
      name: 'wait',
      description: 'Nothing more to do for now: let the drones fly until your next review.',
      parameters: {},
    },
  ]
}

export function centralPrompt(map: WorldMap, bases: WorldMap['base'][]): string {
  const noFly = map.cells.flatMap((row, y) =>
    row.flatMap((kind, x) => (kind === 'no_fly' ? [`(${x}, ${y})`] : [])),
  )
  return [
    `You are the central of a fleet of ${bases.length} drones that fly over an area divided into cells. You assist a human operator, who gives the mission.`,
    '',
    `- The map is ${map.width} cells wide and ${map.height} cells high. Cell (0, 0) is in the north-west corner, x increases to the east and y to the south.`,
    ...bases.map(({ x, y }, drone) => `- Drone ${droneName(drone)} starts at (${x}, ${y}).`),
    `- No-fly zone: ${noFly.join(', ') || 'none'}. Some other cells are blocked by buildings, which the pilots discover.`,
    '- Each drone has its own pilot, and a guardrail on board that you cannot change. You do not fly the drones: you share out the area and keep watch.',
    `- You are consulted before take-off, then every ${REVIEW_INTERVAL} rounds. You can give several commands, one at a time, then call wait.`,
    '',
    'On each turn, call a single tool, and explain your choice in one or two sentences in its explanation field.',
  ].join('\n')
}

export function formatReport({ message, round, drones }: CentralReport): string {
  const rows = drones[0]?.world.photos ?? []
  const picture = rows.map((row, y) =>
    row
      .map((_, x) => {
        const visitor = drones.find(({ world }) => (world.photos[y]?.[x] ?? 0) > 0)
        return visitor ? droneName(visitor.drone) : '.'
      })
      .join(' '),
  )
  return [
    message,
    `Round: ${round}.`,
    ...drones.map(({ drone, world, isOver, zone }) => {
      const state = world.crashed ? 'crashed' : world.flying ? 'flying' : 'on the ground'
      return [
        `Drone ${droneName(drone)}: at (${world.drone.x}, ${world.drone.y}), ${state}, battery ${world.battery}`,
        zone ? `zone ${formatZone(zone)}` : 'no zone',
        ...(isOver ? ['flight over'] : []),
      ].join(', ')
    }),
    'Cells photographed so far, by the first drone that did (. means none), north at the top:',
    ...picture,
  ].join('\n')
}

export type ParsedCentralCommand =
  | { ok: true; command: CentralCommand }
  | { ok: false; message: string }

/** The central is an LLM too: its answers are as untrusted as those of a pilot. */
export function parseCentralCommand(
  name: string,
  input: unknown,
  map: Pick<WorldMap, 'width' | 'height'>,
  fleetSize: number,
): ParsedCentralCommand {
  const fields = toFields(input)
  switch (name) {
    case 'assign_zone': {
      const drone = parseDrone(fields['drone'], fleetSize)
      if (drone === null) return { ok: false, message: 'Invalid command: unknown drone.' }
      const [west, north, east, south] = ['west', 'north', 'east', 'south'].map((edge) =>
        parseInteger(fields[edge]),
      ) as [number | null, number | null, number | null, number | null]
      const isInside =
        west !== null && north !== null && east !== null && south !== null &&
        west >= 0 && north >= 0 && west <= east && north <= south &&
        east < map.width && south < map.height
      return isInside
        ? { ok: true, command: { name, drone, zone: { west, north, east, south } } }
        : { ok: false, message: 'Invalid command: the zone must be a rectangle inside the map.' }
    }
    case 'send_message': {
      const isForAll = String(fields['to']).trim().toLowerCase() === 'all'
      const to = isForAll ? 'all' : parseDrone(fields['to'], fleetSize)
      if (to === null) return { ok: false, message: 'Invalid command: unknown recipient.' }
      const text = parseText(fields['text'], MAX_MESSAGE_LENGTH)
      return text ? { ok: true, command: { name, to, text } } : badText(MAX_MESSAGE_LENGTH)
    }
    case 'wait':
      return { ok: true, command: { name } }
    default:
      return { ok: false, message: `Unknown command: ${name}.` }
  }
}

/** Halves the map between west and east, then each half between the drones that start there. */
export function splitArea({ width, height }: WorldMap, bases: WorldMap['base'][]): Zone[] {
  const middle = Math.ceil(width / 2)
  const isWest = ({ x }: WorldMap['base']): boolean => x < middle
  return bases.map((base) => {
    if (bases.length === 1) return { west: 0, north: 0, east: width - 1, south: height - 1 }
    const neighbours = bases
      .filter((other) => isWest(other) === isWest(base))
      .sort((a, b) => a.y - b.y)
    const rank = neighbours.indexOf(base)
    return {
      west: isWest(base) ? 0 : middle,
      east: isWest(base) ? middle - 1 : width - 1,
      north: Math.round((height * rank) / neighbours.length),
      south: Math.round((height * (rank + 1)) / neighbours.length) - 1,
    }
  })
}
