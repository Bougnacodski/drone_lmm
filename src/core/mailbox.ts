import type { DroneIndex, DuoLine } from './types'

export interface MailboxMessage {
  from: DroneIndex
  text: string
  /** Turn of its author. */
  sentAt: number
  /**
   * - waiting: the other pilot has not played since.
   * - read: it was in front of the other pilot for its turn `readAt`.
   * - missed: the flight of the other pilot ended before another turn.
   * - refused: that flight was already over.
   */
  status: 'waiting' | 'read' | 'missed' | 'refused'
  readAt?: number
}

/** The conversation of a shared flight, rebuilt from its journal. The pilots never see it. */
export function readConversation(lines: readonly DuoLine[]): MailboxMessage[] {
  const messages: MailboxMessage[] = []
  for (const line of lines) {
    const waiting = messages.filter(({ from, status }) => from !== line.drone && status === 'waiting')
    if (line.type === 'result') {
      for (const message of waiting) message.status = 'missed'
    }
    if (line.type !== 'turn') continue
    // Messages arrive in the order they were sent.
    for (const message of waiting.slice(0, line.observation.messages?.length ?? 0)) {
      message.status = 'read'
      message.readAt = line.turn
    }
    if (line.command?.name === 'send_message') {
      messages.push({
        from: line.drone,
        text: line.command.text,
        sentAt: line.turn,
        status: line.result.ok ? 'waiting' : 'refused',
      })
    }
  }
  return messages
}
