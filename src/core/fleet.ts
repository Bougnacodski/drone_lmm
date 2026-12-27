import {
  parseCentralCommand,
  REVIEW_INTERVAL,
  type CentralAgent,
  type CentralReport,
} from './central'
import type { Flight } from './flight'
import type { Radio } from './radio'
import type {
  CentralCommand,
  CentralEntry,
  Decision,
  DroneIndex,
  FlightStatus,
  WorldMap,
  Zone,
} from './types'
import type { Airspace, GridWorld } from './world'

export interface FleetMember {
  flight: Flight
  world: GridWorld
}

export interface FleetOptions {
  /** In the order of their numbers. */
  members: readonly FleetMember[]
  map: WorldMap
  airspace: Airspace
  radio: Radio
  /** Missing when the operator is alone at the central. */
  central?: CentralAgent
  onCentral: (entry: CentralEntry) => void
  onStatus: (status: FlightStatus) => void
}

/** Flies drones in the same area, one turn each, until every flight is over. */
export class Fleet {
  private readonly abort = new AbortController()
  private readonly zones = new Map<DroneIndex, Zone>()
  private paused: Promise<void> | null = null
  private resume: (() => void) | null = null
  private lastResult = { ok: true, message: 'The mission begins.' }
  private hasEnded = false

  constructor(private readonly options: FleetOptions) {}

  pause(): void {
    if (this.paused || this.hasEnded || this.abort.signal.aborted) return
    this.paused = new Promise((resolve) => (this.resume = resolve))
    this.options.members.forEach(({ flight }) => flight.pause())
    this.options.onStatus('paused')
  }

  unpause(): void {
    if (!this.paused) return
    this.release()
    this.options.members.forEach(({ flight }) => flight.unpause())
    this.options.onStatus('running')
  }

  /**
   * Goes straight to the guardrail of each drone. Neither the central nor a pilot
   * is asked, so it works while they think, and even if they do not answer.
   */
  emergencyStop(drone?: DroneIndex): void {
    const { members } = this.options
    const isActive = (index: DroneIndex): boolean => {
      const flight = members[index]?.flight
      return flight !== undefined && !flight.isStopped && !flight.isOver
    }
    const drones = (drone === undefined ? [...members.keys()] : [drone]).filter(isActive)
    drones.forEach((index) => members[index]!.flight.emergencyStop())
    if (![...members.keys()].some(isActive)) {
      this.abort.abort()
      this.release()
    }
    if (drones.length === 0) return
    this.record('operator', { name: 'emergency_stop', drones }, { ok: true, message: 'Stopped.' })
  }

  /** The operator writes to one pilot, or to all of them. */
  send(to: DroneIndex | 'all', text: string): void {
    const command: CentralCommand = { name: 'send_message', to, text }
    this.record('operator', command, this.apply(command, 'operator'))
  }

  async run(): Promise<void> {
    const { members, airspace, radio, onStatus } = this.options
    members.forEach(({ flight }) => flight.begin())
    onStatus('running')
    let active = [...members]
    for (let round = 0; active.length > 0; round++) {
      if (round % REVIEW_INTERVAL === 0) await this.review(round)
      for (const member of active) {
        const { flight, world } = member
        let result = await flight.step()
        // Talking must not cost a turn, or pilots would rather stay silent. Once per
        // turn, so that a talkative pilot cannot keep the others waiting.
        if (!result && flight.hasJustTalked) result = await flight.step()
        // Choosing a cell is not flying: the first move belongs to the same turn.
        if (!result && flight.hasJustChosenCell) result = await flight.step()
        if (!result) continue
        active = active.filter((other) => other !== member)
        radio.close(members.indexOf(member))
        // Nobody pilots it any more: it must not hover in the way for ever.
        if (world.snapshot().flying) airspace.leave(world)
      }
    }
    this.hasEnded = true
    onStatus('ended')
  }

  /**
   * Lets the central act until it waits. Without an answer the drones go on:
   * their pilots and their guardrails do not depend on it.
   */
  private async review(round: number): Promise<void> {
    const { central, members, map } = this.options
    const { signal } = this.abort
    if (!central) return
    // Enough to give a zone and a message to each drone, then to wait.
    for (let left = members.length * 2 + 1; left > 0 && !signal.aborted; left--) {
      let decision: Decision
      try {
        const answer = await central.decide(this.report(round), signal)
        await this.paused
        if (signal.aborted) return
        if (answer.type === 'stopped') return this.fail(answer.detail)
        decision = answer.decision
      } catch (error) {
        if (signal.aborted) return
        return this.fail(error instanceof Error ? error.message : String(error))
      }
      const parsed = parseCentralCommand(decision.name, decision.input, map, members.length)
      const command = parsed.ok ? parsed.command : null
      const outcome = parsed.ok ? this.apply(parsed.command, 'central') : parsed
      this.lastResult = { ok: outcome.ok, message: outcome.message }
      this.record('central', command, outcome, decision)
      if (command?.name === 'wait') return
    }
  }

  private apply(
    command: CentralCommand,
    by: CentralEntry['by'],
  ): { ok: boolean; message: string; delivered?: DroneIndex[] } {
    switch (command.name) {
      case 'assign_zone': {
        const { flight } = this.options.members[command.drone]!
        if (flight.isOver) return { ok: false, message: 'The flight of this drone is over.' }
        flight.assignZone(command.zone)
        this.zones.set(command.drone, command.zone)
        return { ok: true, message: 'Zone assigned.' }
      }
      case 'send_message': {
        const delivered = this.options.radio.send(by, command.to, command.text)
        return delivered.length > 0
          ? { ok: true, message: 'Message sent.', delivered }
          : { ok: false, message: 'Nobody answers: that flight is over.', delivered }
      }
      case 'wait':
        return { ok: true, message: 'The drones fly on.' }
    }
  }

  private report(round: number): CentralReport {
    return {
      ...this.lastResult,
      round,
      drones: this.options.members.map(({ flight, world }, drone) => ({
        drone,
        world: world.snapshot(),
        isOver: flight.isOver,
        zone: this.zones.get(drone),
      })),
    }
  }

  private fail(detail: string): void {
    this.record('central', null, { ok: false, message: `The central gave no command. ${detail}` })
  }

  private record(
    by: CentralEntry['by'],
    command: CentralEntry['command'],
    { ok, message, delivered }: { ok: boolean; message: string; delivered?: DroneIndex[] },
    decision?: Decision,
  ): void {
    this.options.onCentral({
      type: 'central',
      at: new Date().toISOString(),
      by,
      ...(decision && { decision }),
      command,
      result: { ok, message },
      ...(delivered && { delivered }),
      ...(by === 'central' && { usage: this.options.central?.usage?.() }),
    })
  }

  private release(): void {
    this.resume?.()
    this.resume = null
    this.paused = null
  }
}
