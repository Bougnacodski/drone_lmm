import type { Command, CommandName, Direction, DroneIndex, Harness, Recipient } from './types'

export const DIRECTIONS: readonly Direction[] = ['north', 'south', 'east', 'west']

export const BATTERY_COST: Record<CommandName, number> = {
  take_off: 2,
  move: 1,
  look: 0,
  take_photo: 1,
  land: 1,
  finish: 0,
  send_message: 0,
  /** The moves and the photo of the autopilot have their own cost. */
  go_to: 0,
}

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

/** What a pilot can do with its drone. The emergency stop is deliberately not one of them. */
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

/** Replaces `move` with the assisted harness. */
const GO_TO_SPEC: CommandSpec = {
  name: 'go_to',
  description: `Fly to a cell. An autopilot finds the way, around buildings and the no-fly zone. The drone must be flying. Battery cost: ${BATTERY_COST.move} per move, and ${BATTERY_COST.take_photo} for the photo.`,
  parameters: {
    x: { type: 'integer', description: 'x of the cell. It increases to the east.' },
    y: { type: 'integer', description: 'y of the cell. It increases to the south.' },
    photo: { type: 'boolean', description: 'true to photograph this cell on arrival.' },
  },
}

function radioSpec({ self, size }: Crew): CommandSpec {
  const others = Array.from({ length: size }, (_, drone) => drone).filter((drone) => drone !== self)
  return {
    name: 'send_message',
    description: `Radio: send a message ${
      others.length > 0 ? 'to other pilots, who read it on their next turn, or ' : ''
    }to the central, where your operator reads it. Free, and it does not cost your turn: you give another command right after your first message of the turn.`,
    parameters: {
      to: {
        type: 'string',
        enum: [...others.map(droneName), ...(others.length > 0 ? ['all'] : []), 'central'],
        description:
          others.length > 0
            ? 'The drone that gets the message, all for every drone, or central.'
            : 'Always central.',
      },
      text: {
        type: 'string',
        description: `The message, ${MAX_MESSAGE_LENGTH} characters at most.`,
      },
    },
  }
}

/** The commands of a pilot. The harnesses only differ by one of them. */
export const commandSpecs = (crew: Crew = ALONE, harness: Harness = 'simple'): CommandSpec[] => [
  ...DRONE_SPECS.map((spec) => (harness === 'assisted' && spec.name === 'move' ? GO_TO_SPEC : spec)),
  radioSpec(crew),
]

export type ParsedCommand = { ok: true; command: Command } | { ok: false; message: string }

/** Agents are untrusted: nothing reaches the guardrail without going through here. */
export function parseCommand(
  name: string,
  input: unknown,
  crew: Crew = ALONE,
  harness: Harness = 'simple',
): ParsedCommand {
  const fields = toFields(input)
  if (name === (harness === 'assisted' ? 'move' : 'go_to')) return unknownCommand(name)
  switch (name) {
    case 'take_off':
    case 'look':
    case 'take_photo':
    case 'land':
      return { ok: true, command: { name } }
    case 'move': {
      const direction = DIRECTIONS.find((d) => d === fields['direction'])
      return direction
        ? { ok: true, command: { name, direction } }
        : { ok: false, message: 'Invalid command: unknown direction.' }
    }
    case 'go_to': {
      const [x, y] = [parseInteger(fields['x']), parseInteger(fields['y'])]
      if (x === null || y === null) {
        return { ok: false, message: 'Invalid command: x and y must be whole numbers.' }
      }
      const photo = String(fields['photo']).toLowerCase() === 'true'
      return { ok: true, command: { name, x, y, photo } }
    }
    case 'finish':
      return typeof fields['report'] === 'string'
        ? { ok: true, command: { name, report: fields['report'] } }
        : { ok: false, message: 'Invalid command: the report is missing.' }
    case 'send_message': {
      const to = parseRecipient(fields['to'], crew)
      if (to === null) return { ok: false, message: 'Invalid command: unknown recipient.' }
      const text = parseText(fields['text'], MAX_MESSAGE_LENGTH)
      return text ? { ok: true, command: { name, to, text } } : badText(MAX_MESSAGE_LENGTH)
    }
    default:
      return unknownCommand(name)
  }
}

const unknownCommand = (name: string): ParsedCommand => ({
  ok: false,
  message: `Unknown command: ${name}.`,
})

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
