import type { CentralEntry, DroneIndex, FleetLine, Recipient, Sender } from './types'

/**
 * - waiting: the pilot has not played since.
 * - read: it was in front of the pilot for its turn `readAt`.
 * - missed: the flight of the pilot ended before another turn.
 * - refused: that flight was already over.
 */
export interface Receipt {
  drone: DroneIndex
  status: 'waiting' | 'read' | 'missed' | 'refused'
  readAt?: number
}

export interface MailboxMessage {
  type: 'message'
  from: Sender
  to: Recipient
  text: string
  /** Turn of its author. Missing when it comes from the central. */
  sentAt?: number
  /** One per drone it was meant for. Empty when it was for the central. */
  receipts: Receipt[]
  /** The explanation of the LLM of the central. */
  explanation?: string
}

/** Something else that the central did: a zone, a wait or a failure. */
export interface CentralAction {
  type: 'action'
  entry: CentralEntry
}

export type MailboxItem = MailboxMessage | CentralAction

/**
 * The copy kept by the central: every message of a flight and every action of the
 * central, rebuilt from the journal. What a drone received is read from its own
 * turns, not from what the sender claims. Only the operator sees it.
 */
export function readMailbox(lines: readonly FleetLine[]): MailboxItem[] {
  const items: MailboxItem[] = []
  let size = 1
  const over = new Set<DroneIndex>()
  const waitingFor = (drone: DroneIndex): Receipt[] =>
    items.flatMap((item) =>
      item.type === 'message'
        ? item.receipts.filter((receipt) => receipt.drone === drone && receipt.status === 'waiting')
        : [],
    )
  const address = (from: Sender, to: Recipient): Receipt[] => {
    if (to === 'central') return []
    const drones =
      to === 'all' ? Array.from({ length: size }, (_, drone) => drone).filter((d) => d !== from) : [to]
    return drones.map((drone) => ({ drone, status: over.has(drone) ? 'refused' : 'waiting' }))
  }

  for (const line of lines) {
    switch (line.type) {
      case 'fleet':
        size = line.drones
        break
      case 'central': {
        const { by, command, decision } = line
        if (command?.name === 'send_message') {
          const { to, text } = command
          const receipts = address(by, to)
          const explanation = decision?.explanation
          items.push({ type: 'message', from: by, to, text, receipts, ...(explanation && { explanation }) })
        } else items.push({ type: 'action', entry: line })
        break
      }
      case 'result':
        for (const receipt of waitingFor(line.drone)) receipt.status = 'missed'
        over.add(line.drone)
        break
      case 'turn': {
        const { drone, turn, command, observation } = line
        // Messages arrive in the order they were sent.
        for (const receipt of waitingFor(drone).slice(0, observation.messages?.length ?? 0)) {
          receipt.status = 'read'
          receipt.readAt = turn
        }
        if (command?.name === 'send_message') {
          const { to, text } = command
          items.push({ type: 'message', from: drone, to, text, sentAt: turn, receipts: address(drone, to) })
        }
        break
      }
    }
  }
  return items
}
