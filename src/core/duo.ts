import type { Flight, RadioLink } from './flight'
import type { DroneIndex, FlightStatus } from './types'
import type { Airspace, GridWorld } from './world'

/** Carries messages both ways between two pilots. */
export class Radio {
  private readonly inboxes: [string[], string[]] = [[], []]
  private readonly closed: [boolean, boolean] = [false, false]

  link(drone: DroneIndex): RadioLink {
    const other = drone === 0 ? 1 : 0
    return {
      send: (text) => {
        if (this.closed[other]) return false
        this.inboxes[other].push(text)
        return true
      },
      receive: () => this.inboxes[drone].splice(0),
    }
  }

  close(drone: DroneIndex): void {
    this.closed[drone] = true
  }
}

export interface DuoMember {
  flight: Flight
  world: GridWorld
}

/** Flies two drones in the same area, one turn each, until both flights are over. */
export class Duo {
  constructor(
    private readonly members: readonly [DuoMember, DuoMember],
    private readonly airspace: Airspace,
    private readonly radio: Radio,
    private readonly onStatus: (status: FlightStatus) => void,
  ) {}

  pause(): void {
    this.members.forEach(({ flight }) => flight.pause())
    this.onStatus('paused')
  }

  unpause(): void {
    this.members.forEach(({ flight }) => flight.unpause())
    this.onStatus('running')
  }

  /** Brings both drones down at once. */
  emergencyStop(): void {
    this.members.forEach(({ flight }) => flight.emergencyStop())
  }

  async run(): Promise<void> {
    this.members.forEach(({ flight }) => flight.begin())
    this.onStatus('running')
    let active = [...this.members]
    while (active.length > 0) {
      for (const member of active) {
        const { flight } = member
        let result = await flight.step()
        // Talking must not cost a turn, or pilots would rather stay silent. Once per
        // turn, so that a talkative pilot cannot keep the other one waiting.
        if (!result && flight.hasJustTalked) result = await flight.step()
        if (!result) continue
        active = active.filter((other) => other !== member)
        this.radio.close(member === this.members[0] ? 0 : 1)
        // Nobody pilots it any more: it must not hover in the way for ever.
        if (member.world.snapshot().flying) this.airspace.leave(member.world)
      }
    }
    this.onStatus('ended')
  }
}
