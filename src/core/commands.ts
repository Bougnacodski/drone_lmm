import type {
  Cell,
  Command,
  Direction,
  DroneCommand,
  DroneIndex,
  InstrumentCommand,
  InstrumentId,
  PlanStop,
  Recipient,
} from './types'

export const DIRECTIONS: readonly Direction[] = ['north', 'south', 'east', 'west']

export const BATTERY_COST: Record<DroneCommand['name'], number> = {
  take_off: 2,
  move: 1,
  look: 0,
  take_photo: 1,
  land: 1,
  finish: 0,
}

export const MAX_NOTE_LENGTH = 1000
/** For all the notes of one author: they have to fit in the context of a small model. */
export const MAX_NOTEBOOK_LENGTH = 4000
export const MAX_PAST_FLIGHTS = 5
export const MAX_MESSAGE_LENGTH = 500
export const MAX_SIGN_LENGTH = 500

/** One corner of the area each. More would make a round of LLMs very long. */
export const MAX_DRONES = 4

export const droneName = (drone: DroneIndex): string => String.fromCharCode(65 + drone)

/** Accepts "B" as well as "Drone B". */
export function parseDrone(value: unknown, fleetSize: number): DroneIndex | null {
  const name = typeof value === 'string' ? value.trim().replace(/^drone\s*/i, '').toUpperCase() : ''
  const drone = Array.from({ length: fleetSize }, (_, index) => droneName(index)).indexOf(name)
  return drone < 0 ? null : drone
}

/** The place of a pilot in its fleet. */
export interface Crew {
  self: DroneIndex
  size: number
}

export const ALONE: Crew = { self: 0, size: 1 }

export interface CommandSpec {
  name: string
  description: string
  /** JSON Schema properties. Every property is required. */
  parameters: Record<string, { type: string; description: string } & Record<string, unknown>>
}

/** What a pilot can always do. The emergency stop is deliberately not one of them. */
const DRONE_SPECS: readonly CommandSpec[] = [
  {
    name: 'take_off',
    description: `Take off. Battery cost: ${BATTERY_COST.take_off}.`,
    parameters: {},
  },
  {
    name: 'move',
    description: `Move one cell. The drone must be flying. Battery cost: ${BATTERY_COST.move}, even when an obstacle blocks the way.`,
    parameters: {
      direction: {
        type: 'string',
        enum: [...DIRECTIONS],
        description: 'north: y - 1. south: y + 1. east: x + 1. west: x - 1.',
      },
    },
  },
  {
    name: 'look',
    description: 'Describe the four neighbouring cells. Free.',
    parameters: {},
  },
  {
    name: 'take_photo',
    description: `Photograph the cell below the drone. The drone must be flying. Battery cost: ${BATTERY_COST.take_photo}.`,
    parameters: {},
  },
  {
    name: 'land',
    description: `Land on the cell below the drone. Battery cost: ${BATTERY_COST.land}.`,
    parameters: {},
  },
  {
    name: 'finish',
    description: 'End the mission with a report for your operator. Free.',
    parameters: {
      report: { type: 'string', description: 'Report of what you did.' },
    },
  },
]

const cellParameters = (prefix: string, label: string): CommandSpec['parameters'] => ({
  [`${prefix}_x`]: { type: 'integer', description: `x of the ${label} cell.` },
  [`${prefix}_y`]: { type: 'integer', description: `y of the ${label} cell.` },
})

const INSTRUMENT_SPECS: Record<Exclude<InstrumentId, 'radio'>, readonly CommandSpec[]> = {
  gps: [
    {
      name: 'find_route',
      description:
        'GPS: give the shortest route between two cells, around the buildings. It does not move the drone. Free.',
      parameters: { ...cellParameters('from', 'starting'), ...cellParameters('to', 'destination') },
    },
  ],
  flight_plan: [
    {
      name: 'check_plan',
      description:
        'Flight planner, only before take-off: compute the battery, the score and the no-fly zone entries of a plan. The drone would take off, visit the stops in order, take the photos and land on the last stop. Between two stops, the planner takes the shortest route outside the no-fly zone. Call it again to revise the plan: the last one checked is your flight plan. You still have to fly it yourself. Free.',
      parameters: {
        stops: {
          type: 'array',
          description: 'The stops, in order.',
          items: {
            type: 'object',
            properties: {
              x: { type: 'integer' },
              y: { type: 'integer' },
              photos: {
                type: 'integer',
                description: 'Photos to take there. 0 only flies through the cell.',
              },
            },
            required: ['x', 'y', 'photos'],
            additionalProperties: false,
          },
        },
      },
    },
  ],
  notebook: [
    {
      name: 'read_notes',
      description: 'Notebook: read the notes you wrote, on this flight and earlier ones. Free.',
      parameters: {},
    },
    {
      name: 'write_note',
      description: `Notebook: add a note for later. You keep it on your next flights. The notebook holds ${MAX_NOTEBOOK_LENGTH} characters, then the oldest notes are erased. Free.`,
      parameters: {
        text: { type: 'string', description: `The note, ${MAX_NOTE_LENGTH} characters at most.` },
      },
    },
  ],
  history: [
    {
      name: 'read_past_flights',
      description: `Flight history: your last ${MAX_PAST_FLIGHTS} flights on this map, with their mission, score, photos and report. Free.`,
      parameters: {},
    },
  ],
}

function radioSpec({ self, size }: Crew): CommandSpec {
  const others = Array.from({ length: size }, (_, drone) => drone).filter((drone) => drone !== self)
  return {
    name: 'send_message',
    description:
      'Radio: send a message to other pilots, who read it on their next turn, or to the central, where your operator reads it. Free, and it does not cost your turn: you give another command right after your first message of the turn.',
    parameters: {
      to: {
        type: 'string',
        enum: [...others.map(droneName), ...(others.length > 0 ? ['all'] : []), 'central'],
        description: 'The drone that gets the message, all for every drone, or central.',
      },
      text: {
        type: 'string',
        description: `The message, ${MAX_MESSAGE_LENGTH} characters at most.`,
      },
    },
  }
}

/** The order in which the pilot reads about its instruments. */
const INSTRUMENTS: readonly InstrumentId[] = ['gps', 'flight_plan', 'notebook', 'history', 'radio']

/**
 * No memory in a fleet: two drones with the same model would share it, and talk
 * through it even without a radio.
 */
export function instrumentsFor(fleetSize: number): readonly InstrumentId[] {
  return fleetSize === 1
    ? INSTRUMENTS
    : INSTRUMENTS.filter((id) => id !== 'notebook' && id !== 'history')
}

/** The commands of a pilot that was given these instruments. */
export function commandSpecs(
  instruments: readonly InstrumentId[],
  crew: Crew = ALONE,
): CommandSpec[] {
  return [
    ...DRONE_SPECS,
    ...instruments.flatMap((id) => (id === 'radio' ? [radioSpec(crew)] : INSTRUMENT_SPECS[id])),
  ]
}

export function isInstrument(command: Command): command is InstrumentCommand {
  return !Object.hasOwn(BATTERY_COST, command.name)
}

const MAX_STOPS = 200
const MAX_PHOTOS_PER_STOP = 1000

export type ParsedCommand = { ok: true; command: Command } | { ok: false; message: string }

/** Agents are untrusted: nothing reaches the guardrail without going through here. */
export function parseCommand(
  name: string,
  input: unknown,
  instruments: readonly InstrumentId[] = [],
  crew: Crew = ALONE,
): ParsedCommand {
  const fields = toFields(input)
  if (!commandSpecs(instruments).some((spec) => spec.name === name)) {
    return { ok: false, message: `Unknown command: ${name}.` }
  }

  switch (name) {
    case 'take_off':
    case 'look':
    case 'take_photo':
    case 'land':
    case 'read_notes':
    case 'read_past_flights':
      return { ok: true, command: { name } }
    case 'move': {
      const direction = DIRECTIONS.find((d) => d === fields['direction'])
      return direction
        ? { ok: true, command: { name, direction } }
        : { ok: false, message: 'Invalid command: unknown direction.' }
    }
    case 'finish':
      return typeof fields['report'] === 'string'
        ? { ok: true, command: { name, report: fields['report'] } }
        : { ok: false, message: 'Invalid command: the report is missing.' }
    case 'find_route': {
      const from = parseCell(fields['from_x'], fields['from_y'])
      const to = parseCell(fields['to_x'], fields['to_y'])
      return from && to
        ? { ok: true, command: { name, from, to } }
        : { ok: false, message: 'Invalid command: the coordinates must be whole numbers.' }
    }
    case 'check_plan': {
      const stops = parseStops(fields['stops'])
      return stops
        ? { ok: true, command: { name, stops } }
        : {
            ok: false,
            message: `Invalid command: stops must be a list of 1 to ${MAX_STOPS} items with x, y and photos, all whole numbers.`,
          }
    }
    case 'write_note': {
      const text = parseText(fields['text'], MAX_NOTE_LENGTH)
      return text ? { ok: true, command: { name, text } } : badText(MAX_NOTE_LENGTH)
    }
    case 'send_message': {
      const to = parseRecipient(fields['to'], crew)
      if (to === null) return { ok: false, message: 'Invalid command: unknown recipient.' }
      const text = parseText(fields['text'], MAX_MESSAGE_LENGTH)
      return text ? { ok: true, command: { name, to, text } } : badText(MAX_MESSAGE_LENGTH)
    }
    default:
      return { ok: false, message: `Unknown command: ${name}.` }
  }
}

export const badText = (limit: number): { ok: false; message: string } => ({
  ok: false,
  message: `Invalid command: the text must have 1 to ${limit} characters.`,
})

/** null when it is missing or too long. */
export function parseText(value: unknown, limit: number): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= limit ? text : null
}

/** Small models forget the field: the message then goes to everyone. */
function parseRecipient(value: unknown, { self, size }: Crew): Recipient | null {
  const name = String(value ?? 'all').trim().toLowerCase()
  if (name === 'central') return 'central'
  if (name === 'all') return size > 1 ? 'all' : 'central'
  const drone = parseDrone(value, size)
  return drone === self ? null : drone
}

export function toFields(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
}

/** Small models sometimes write numbers as text. */
export function parseInteger(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return Number.isSafeInteger(number) ? (number as number) : null
}

function parseCell(x: unknown, y: unknown): Cell | null {
  const cell = { x: parseInteger(x), y: parseInteger(y) }
  return cell.x === null || cell.y === null ? null : { x: cell.x, y: cell.y }
}

function parseStops(value: unknown): PlanStop[] | null {
  let list = value
  if (typeof value === 'string') {
    // Small models also write lists as text.
    try {
      list = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_STOPS) return null

  const stops: PlanStop[] = []
  for (const item of list) {
    const fields = toFields(item)
    const cell = parseCell(fields['x'], fields['y'])
    const photos = parseInteger(fields['photos'])
    if (!cell || photos === null || photos < 0 || photos > MAX_PHOTOS_PER_STOP) return null
    stops.push({ ...cell, photos })
  }
  return stops
}
