import type { Command, CommandName, Direction } from './types'

export const DIRECTIONS: readonly Direction[] = ['north', 'south', 'east', 'west']

export const BATTERY_COST: Record<CommandName, number> = {
  take_off: 2,
  move: 1,
  look: 0,
  take_photo: 1,
  land: 1,
  finish: 0,
}

interface CommandSpec {
  name: CommandName
  description: string
  /** JSON Schema properties. Every property is required. */
  parameters: Record<string, { type: 'string'; description: string; enum?: string[] }>
}

/** The only actions an agent has. The emergency stop is deliberately not one of them. */
export const COMMAND_SPECS: readonly CommandSpec[] = [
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

export type ParsedCommand = { ok: true; command: Command } | { ok: false; message: string }

/** Agents are untrusted: nothing reaches the guardrail without going through here. */
export function parseCommand(name: string, input: unknown): ParsedCommand {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}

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
    case 'finish':
      return typeof fields['report'] === 'string'
        ? { ok: true, command: { name, report: fields['report'] } }
        : { ok: false, message: 'Invalid command: the report is missing.' }
    default:
      return { ok: false, message: `Unknown command: ${name}.` }
  }
}
