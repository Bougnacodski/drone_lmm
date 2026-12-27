import type { RadioLink } from './flight'
import type { DroneIndex, RadioMessage, Recipient, Sender } from './types'

/** Carries messages straight from one pilot to another: it works without the central. */
export class Radio {
  private readonly inboxes: RadioMessage[][]
  private readonly closed = new Set<DroneIndex>()

  constructor(size: number) {
    this.inboxes = Array.from({ length: size }, () => [])
  }

  link(drone: DroneIndex): RadioLink {
    return {
      send: (to, text) => this.send(drone, to, text),
      hasMessages: () => this.inboxes[drone]!.length > 0,
      receive: () => this.inboxes[drone]!.splice(0),
    }
  }

  /** Returns the drones that got it. The central reads its messages in the journal. */
  send(from: Sender, to: Recipient, text: string): DroneIndex[] {
    const delivered = [...this.inboxes.keys()].filter(
      (drone) => (to === 'all' ? drone !== from : drone === to) && !this.closed.has(drone),
    )
    for (const drone of delivered) this.inboxes[drone]!.push({ from, text })
    return delivered
  }

  close(drone: DroneIndex): void {
    this.closed.add(drone)
  }
}
