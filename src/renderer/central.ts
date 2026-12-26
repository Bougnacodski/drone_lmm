import type { FlightRequest } from '../core/api'
import { droneName, MAX_DRONES } from '../core/commands'
import { readMailbox } from '../core/mailbox'
import { DEFAULT_FLEET_MISSION, DEFAULT_MISSION, formatZone } from '../core/mission'
import type {
  DroneIndex,
  FleetEvent,
  FleetLine,
  FlightStatus,
  WorldSnapshot,
  Zone,
} from '../core/types'
import { attempt, byId, create, createButton, createOption } from './dom'
import { describePilot, OUTCOME_LABEL } from './log'
import { renderItem } from './mailbox'
import type { Pilots } from './pilots'
import { setUpServers } from './servers'

/** What the operator reads about one drone during a flight. */
interface DroneState {
  pilot: string
  world: WorldSnapshot
  zone?: Zone
  /** Why it does not fly any more. */
  end?: string
}

interface DroneCard {
  item: HTMLLIElement
  pilot: HTMLElement
  orders: HTMLInputElement
  state: HTMLElement
  stop: HTMLButtonElement
}

export interface Central {
  /** What the operator chose for the next flight. */
  request: () => Pick<FlightRequest, 'mission' | 'drones' | 'central'>
  setFleetSize: (size: number) => void
  handle: (event: FleetEvent) => void
  /** The operator chose other models. */
  showPilots: () => void
  /** Looks for servers, and offers their models. */
  refresh: () => Promise<void>
}

/** The Central tab: mission, fleet, servers and messages. */
export function setUpCentral(pilots: Pilots, onOpenTurn: (label: string) => void): Central {
  const mission = byId<HTMLTextAreaElement>('mission')
  const conversation = byId<HTMLOListElement>('conversation')
  const recipient = byId<HTMLSelectElement>('recipient')
  const message = byId<HTMLTextAreaElement>('message')
  const send = byId<HTMLButtonElement>('send')
  const composerError = byId('composer-error')

  let status: FlightStatus = 'ended'
  let fleetSize = 1
  let states: DroneState[] = []
  /** The flight shown, as in its journal. */
  let lines: FleetLine[] = []

  const servers = setUpServers(async (found) => {
    pilots.offer(found, await window.drone.getSettings())
    showFleet()
  })
  const cards = Array.from({ length: MAX_DRONES }, (_, drone) => createCard(drone))
  byId('fleet').append(...cards.map(({ item }) => item))

  function createCard(drone: DroneIndex): DroneCard {
    const name = droneName(drone)
    const item = create('li', `drone-${drone + 1}`)
    const head = create('div', 'panel-head')
    const state = create('p', 'hint')
    const stop = createButton('Stop', () => {
      void attempt(composerError, () => window.drone.stopFlight(drone))
    })
    stop.className = 'danger'
    stop.setAttribute('aria-label', `Emergency stop of drone ${name}`)
    head.append(create('h3', 'name', `Drone ${name}`), stop)
    const pilot = create('p')
    const ordersLabel = create('label', '', 'Orders for this drone only (optional)')
    const orders = create('input')
    orders.maxLength = 1000
    ordersLabel.append(orders)
    item.append(head, pilot, state, ordersLabel)
    return { item, pilot, orders, state, stop }
  }

  /** Live state during a flight or a replay, otherwise only the choices. */
  function showFleet(): void {
    const flying = status !== 'ended'
    cards.forEach(({ item, pilot, orders, state, stop }, drone) => {
      const shown = states[drone]
      // A replay may have more drones than the next flight.
      item.hidden = drone >= Math.max(fleetSize, states.length)
      state.textContent = shown ? describe(shown) : 'Ready.'
      pilot.textContent = shown?.pilot ?? pilots.nameOf(drone)
      orders.disabled = flying
      stop.disabled = !flying || shown?.end !== undefined
    })
    mission.disabled = flying
    pilots.setDisabled(flying)
    recipient.disabled = !flying
    message.disabled = !flying
    send.disabled = !flying
    message.placeholder = flying ? 'The pilot reads it on its next turn.' : 'Start a flight to write to the pilots.'
  }

  function describe({ world, zone, end }: DroneState): string {
    const { drone, flying, crashed, battery } = world
    const place = crashed ? 'crashed' : flying ? 'flying' : 'on the ground'
    return [
      `(${drone.x}, ${drone.y}), ${place}, battery ${battery}.`,
      ...(zone ? [`Zone: ${formatZone(zone)}.`] : []),
      ...(end ? [`${end}.`] : []),
    ].join(' ')
  }

  /** The whole conversation, even when the map shows an earlier turn. */
  function showMailbox(): void {
    const items = readMailbox(lines)
    const isNew = items.length > conversation.childElementCount
    conversation.replaceChildren(...items.map((item) => renderItem(item, onOpenTurn)))
    if (isNew) conversation.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }

  function setFleetSize(size: number): void {
    // The default mission follows the number of drones, until the operator writes another one.
    const [previous, next] = [fleetSize, size].map((count) =>
      count > 1 ? DEFAULT_FLEET_MISSION : DEFAULT_MISSION,
    )
    if (mission.value === previous) mission.value = next!
    fleetSize = size
    states = []
    recipient.replaceChildren(
      ...(size > 1 ? [createOption('all', 'Every drone')] : []),
      ...cards.slice(0, size).map((_, drone) => createOption(String(drone), `Drone ${droneName(drone)}`)),
    )
    showFleet()
  }

  function handle(event: FleetEvent): void {
    switch (event.type) {
      case 'status':
        status = event.status
        return showFleet()
      case 'fleet':
        lines = []
        states = []
        break
      case 'header':
        states[event.drone] = { pilot: describePilot(event), world: event.world }
        break
      case 'turn':
        states[event.drone] = { ...states[event.drone]!, world: event.world }
        break
      case 'result':
        states[event.drone] = {
          ...states[event.drone]!,
          world: event.world,
          end: OUTCOME_LABEL[event.outcome],
        }
        break
      case 'central': {
        const { command, result } = event
        if (!result.ok) break
        if (command?.name === 'assign_zone') states[command.drone]!.zone = command.zone
        if (command?.name === 'emergency_stop') {
          for (const drone of command.drones) {
            const state = states[drone]!
            states[drone] = {
              ...state,
              world: { ...state.world, flying: false },
              end: OUTCOME_LABEL.emergency_stop,
            }
          }
        }
        break
      }
    }
    lines.push(event)
    showFleet()
    showMailbox()
  }

  byId('composer').addEventListener('submit', (event) => {
    event.preventDefault()
    const to = recipient.value === 'all' ? 'all' : Number(recipient.value)
    void attempt(composerError, async () => {
      await window.drone.sendMessage(to, message.value)
      message.value = ''
    })
  })

  mission.value = DEFAULT_MISSION
  setFleetSize(1)
  return {
    request: () => ({
      mission: mission.value,
      drones: pilots
        .drones()
        .map((choice, drone) => ({ ...choice, orders: cards[drone]!.orders.value })),
      central: pilots.assistant(),
    }),
    setFleetSize,
    handle,
    showPilots: () => {
      // The last flight had other models.
      states = []
      showFleet()
    },
    refresh: servers.refresh,
  }
}
