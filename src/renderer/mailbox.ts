import { droneName } from '../core/commands'
import type { CentralAction, MailboxItem, MailboxMessage, Receipt } from '../core/mailbox'
import { formatZone } from '../core/mission'
import type { DroneIndex, Sender } from '../core/types'
import { create } from './dom'
import { describeRecipient } from './log'

/** How a turn is called in the flight log. */
export const turnLabel = (drone: DroneIndex, turn: number): string => `${droneName(drone)}${turn}`

/** `onOpen` shows a turn of the flight log. */
export function renderItem(item: MailboxItem, onOpen: (label: string) => void): HTMLLIElement {
  return item.type === 'message' ? renderMessage(item, onOpen) : renderAction(item)
}

function renderMessage(
  { from, to, text, sentAt, receipts, explanation }: MailboxMessage,
  onOpen: (label: string) => void,
): HTMLLIElement {
  const item = create('li', typeof from === 'number' ? `drone-${from + 1}` : 'ground')
  const label = typeof from === 'number' && sentAt !== undefined ? turnLabel(from, sentAt) : null
  const box = create(label ? 'button' : 'div', 'box')
  const sender = label ? `${nameSender(from)} · ${label}` : nameSender(from)
  box.append(
    create('span', 'name', `${sender}, to ${describeRecipient(to)}`),
    create('span', 'text', text),
    ...(explanation ? [create('span', 'hint', `Why: ${explanation}`)] : []),
  )
  if (receipts.length > 0) box.append(create('span', 'hint', receipts.map(describeReceipt).join(' ')))
  if (label && box instanceof HTMLButtonElement) {
    box.type = 'button'
    box.title = 'Show the turn where it was sent'
    box.addEventListener('click', () => onOpen(label))
  }
  item.append(box)
  return item
}

function renderAction({ entry }: CentralAction): HTMLLIElement {
  const { by, command, result, decision } = entry
  const item = create('li', 'action')
  item.append(create('p', result.ok ? '' : 'failed', `${nameSender(by)}: ${describeAction()}`))
  if (decision?.explanation) item.append(create('p', 'hint', decision.explanation))
  if (decision?.reasoning) {
    const details = create('details', 'hint')
    details.append(create('summary', '', 'Reasoning'), create('p', '', decision.reasoning))
    item.append(details)
  }
  return item

  function describeAction(): string {
    if (!result.ok) return result.message
    switch (command?.name) {
      case 'assign_zone':
        return `zone of drone ${droneName(command.drone)}, ${formatZone(command.zone)}`
      case 'emergency_stop':
        return `emergency stop of ${command.drones.map(droneName).join(', ')}`
      default:
        return 'nothing more for now'
    }
  }
}

function nameSender(from: Sender): string {
  if (from === 'operator') return 'You'
  return from === 'central' ? 'Central' : `Drone ${droneName(from)}`
}

function describeReceipt({ drone, status, readAt = 0 }: Receipt): string {
  const name = droneName(drone)
  switch (status) {
    case 'read':
      return `Read by ${name} at turn ${turnLabel(drone, readAt)}.`
    case 'waiting':
      return `Not read by ${name} yet.`
    case 'missed':
      return `Too late: ${name} played no turn after it.`
    case 'refused':
      return `Not delivered: the flight of ${name} was over.`
  }
}
