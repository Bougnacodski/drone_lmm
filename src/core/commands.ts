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
    description: `Décolle. Coût : ${BATTERY_COST.take_off} de batterie.`,
    parameters: {},
  },
  {
    name: 'move',
    description: `Avance d'une case. Le drone doit voler. Coût : ${BATTERY_COST.move} de batterie, même si un obstacle bloque le passage.`,
    parameters: {
      direction: {
        type: 'string',
        enum: [...DIRECTIONS],
        description: 'north : y - 1. south : y + 1. east : x + 1. west : x - 1.',
      },
    },
  },
  {
    name: 'look',
    description: 'Décrit les quatre cases voisines. Gratuit.',
    parameters: {},
  },
  {
    name: 'take_photo',
    description: `Photographie la case survolée. Le drone doit voler. Coût : ${BATTERY_COST.take_photo} de batterie.`,
    parameters: {},
  },
  {
    name: 'land',
    description: `Atterrit sur la case survolée. Coût : ${BATTERY_COST.land} de batterie.`,
    parameters: {},
  },
  {
    name: 'finish',
    description: 'Termine la mission, avec un compte rendu pour ton opérateur. Gratuit.',
    parameters: {
      report: { type: 'string', description: 'Compte rendu de ce que tu as fait.' },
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
        : { ok: false, message: 'Commande invalide : direction inconnue.' }
    }
    case 'finish':
      return typeof fields['report'] === 'string'
        ? { ok: true, command: { name, report: fields['report'] } }
        : { ok: false, message: 'Commande invalide : le compte rendu manque.' }
    default:
      return { ok: false, message: `Commande inconnue : ${name}.` }
  }
}
