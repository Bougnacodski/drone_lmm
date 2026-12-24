import type { MailboxMessage } from '../core/mailbox'
import type { DroneIndex } from '../core/types'
import { create } from './dom'

export const NAMES = ['A', 'B'] as const

/** How a turn is called in the flight log. */
export const turnLabel = (drone: DroneIndex, turn: number): string => `${NAMES[drone]}${turn}`

export function renderMessage(message: MailboxMessage, onSelect: () => void): HTMLLIElement {
  const { from, text, sentAt, status } = message
  const item = create('li', `drone-${from + 1}`)
  const button = create('button')
  button.type = 'button'
  button.title = 'Show the turn where it was sent'
  button.append(
    create('span', 'name', `Drone ${NAMES[from]} · ${turnLabel(from, sentAt)}`),
    create('span', 'text', text),
    create('span', status === 'read' ? 'hint' : 'hint unread', describeStatus(message)),
  )
  button.addEventListener('click', onSelect)
  item.append(button)
  return item
}

function describeStatus({ from, status, readAt = 0 }: MailboxMessage): string {
  const reader = from === 0 ? 1 : 0
  switch (status) {
    case 'read':
      return `Read by ${NAMES[reader]} at turn ${turnLabel(reader, readAt)}`
    case 'waiting':
      return `Not read by ${NAMES[reader]} yet`
    case 'missed':
      return `Too late: ${NAMES[reader]} played no turn after it`
    case 'refused':
      return `Not delivered: the flight of ${NAMES[reader]} was over`
  }
}
