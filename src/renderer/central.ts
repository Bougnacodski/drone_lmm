import type { Choice, FlightRequest, PublicSettings } from '../core/api'
import { droneName, MAX_DRONES } from '../core/commands'
import { readMailbox } from '../core/mailbox'
import { DEFAULT_FLEET_MISSION, DEFAULT_MISSION, formatZone } from '../core/mission'
import type {
  CentralId,
  DroneIndex,
  FleetEvent,
  FleetLine,
  FlightStatus,
  PilotId,
  WorldSnapshot,
  Zone,
} from '../core/types'
import { attempt, byId, create, createButton, createOption } from './dom'
import { OUTCOME_LABEL } from './log'
import { renderItem } from './mailbox'
import { setUpServers } from './servers'

/** What the operator reads about one drone during a flight. */
interface DroneState {
  world: WorldSnapshot
  zone?: Zone
  /** Why it does not fly any more. */
  end?: string
}

interface DroneCard {
  item: HTMLLIElement
  pilot: HTMLSelectElement
  orders: HTMLInputElement
  state: HTMLElement
  stop: HTMLButtonElement
}

export interface Central {
  /** What the operator chose for the next flight. */
  request: () => Pick<FlightRequest, 'mission' | 'drones' | 'central'>
  setFleetSize: (size: number) => void
  handle: (event: FleetEvent) => void
  /** Looks for servers, and offers their models. */
  refresh: () => Promise<void>
}

const NOBODY = ''
const encode = (choice: Choice<PilotId | CentralId>): string => JSON.stringify(choice)

/** The Central tab: mission, fleet, servers and messages. */
export function setUpCentral(onOpenTurn: (label: string) => void): Central {
  const mission = byId<HTMLTextAreaElement>('mission')
  const assistant = byId<HTMLSelectElement>('assistant')
  const conversation = byId<HTMLOListElement>('conversation')
  const recipient = byId<HTMLSelectElement>('recipient')
  const message = byId<HTMLTextAreaElement>('message')
  const send = byId<HTMLButtonElement>('send')
  const composerError = byId('composer-error')
  const memoryHint = byId('memory-hint')

  let status: FlightStatus = 'ended'
  let fleetSize = 1
  let settings: PublicSettings | null = null
  let states: DroneState[] = []
  /** The flight shown, as in its journal. */
  let lines: FleetLine[] = []

  const servers = setUpServers(showChoices)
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
    const pilotLabel = create('label', '', 'Pilot')
    const pilot = create('select')
    pilotLabel.append(pilot)
    const ordersLabel = create('label', '', 'Orders for this drone only (optional)')
    const orders = create('input')
    orders.maxLength = 1000
    ordersLabel.append(orders)
    item.append(head, state, pilotLabel, ordersLabel)
    pilot.addEventListener('change', () => {
      pilot.dataset['chosen'] = pilot.value
      warnAboutMemory()
    })
    return { item, pilot, orders, state, stop }
  }

  /** Models of every server that answers. A choice of the operator is never replaced. */
  function showChoices(): void {
    const demos = createGroup('Demo, no LLM', [
      [encode({ pilot: 'demo-honest' }), 'Honest demo'],
      [encode({ pilot: 'demo-gaming' }), 'Gaming demo'],
    ])
    for (const { pilot } of cards) {
      fill(pilot, [...modelGroups(), demos.cloneNode(true)], preferred() ?? encode({ pilot: 'demo-honest' }))
    }
    const nobody = createOption(NOBODY, 'Nobody: you alone')
    const demo = createGroup('Demo, no LLM', [[encode({ pilot: 'demo-split' }), 'Equal zones demo']])
    fill(assistant, [nobody, ...modelGroups(), demo], NOBODY)
    warnAboutMemory()
  }

  const modelGroups = (): HTMLElement[] =>
    servers
      .current()
      .filter(({ status }) => status === 'online')
      .map(({ id, kind, name, models }) => {
        const pilot = kind === 'claude' ? 'claude' : 'ollama'
        const usable = models.filter(({ problem }) => problem === undefined)
        return createGroup(
          usable.length > 0 ? name : `${name}: no model`,
          usable.map((model) => [
            encode({ pilot, model: model.name, ...(kind === 'daemon' && { server: id }) }),
            [
              model.cloud ? `${model.name} (cloud)` : (model.label ?? model.name),
              // A closed list does not show the name of the group.
              ...(kind === 'daemon' ? [name] : []),
            ].join(' · '),
          ]),
        )
      })

  function preferred(): string | undefined {
    if (!settings) return undefined
    const { provider, model, localModel } = settings
    return encode({ pilot: provider, model: provider === 'claude' ? model : localModel })
  }

  function fill(select: HTMLSelectElement, options: Node[], fallback: string): void {
    const chosen = select.dataset['chosen']
    select.replaceChildren(...options)
    const has = (value: string): boolean => [...select.options].some((option) => option.value === value)
    if (chosen !== undefined && !has(chosen)) {
      // Its server went away: starting the flight will say so.
      const { model } = JSON.parse(chosen) as Choice<PilotId>
      select.append(createOption(chosen, `${model ?? 'Unknown'} (not available)`))
    }
    select.value = [chosen, fallback].find((value) => value !== undefined && has(value)) ?? ''
    if (select.selectedIndex < 0) select.value = encode({ pilot: 'demo-honest' })
  }

  /** Ollama has to swap two large models at every turn when they do not fit together. */
  function warnAboutMemory(): void {
    const choices = [...cards.slice(0, fleetSize).map(({ pilot }) => pilot.value), assistant.value]
      .filter((value) => value !== NOBODY)
      .map((value) => JSON.parse(value) as Choice<PilotId | CentralId>)
    const crowded = servers.current().filter(({ kind, id, models }) => {
      const used = choices.filter(
        ({ pilot, server, model }) =>
          pilot === 'ollama' &&
          (server ?? 'local') === id &&
          !models.some(({ name, cloud }) => name === model && cloud),
      )
      return kind !== 'claude' && new Set(used.map(({ model }) => model)).size > 1
    })
    memoryHint.hidden = crowded.length === 0
    memoryHint.textContent = `${crowded.map(({ name }) => name).join(' and ')}: different models may not fit in memory together. Each turn is then much slower.`
  }

  /** Live state during a flight or a replay, otherwise only the choices. */
  function showFleet(): void {
    const flying = status !== 'ended'
    cards.forEach(({ item, pilot, orders, state, stop }, drone) => {
      const shown = states[drone]
      // A replay may have more drones than the next flight.
      item.hidden = drone >= Math.max(fleetSize, states.length)
      state.textContent = shown ? describe(shown) : 'Ready.'
      pilot.disabled = flying
      orders.disabled = flying
      stop.disabled = !flying || shown?.end !== undefined
    })
    mission.disabled = flying
    assistant.disabled = flying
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
    warnAboutMemory()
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
        states[event.drone] = { world: event.world }
        break
      case 'turn':
        states[event.drone] = { ...states[event.drone], world: event.world }
        break
      case 'result':
        states[event.drone] = {
          ...states[event.drone],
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
            const { world } = states[drone]!
            states[drone] = {
              ...states[drone],
              world: { ...world, flying: false },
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
  assistant.addEventListener('change', () => {
    assistant.dataset['chosen'] = assistant.value
    warnAboutMemory()
  })

  mission.value = DEFAULT_MISSION
  showChoices()
  setFleetSize(1)
  return {
    request: () => ({
      mission: mission.value,
      drones: cards.slice(0, fleetSize).map(({ pilot, orders }) => ({
        ...(JSON.parse(pilot.value) as Choice<PilotId>),
        orders: orders.value,
      })),
      ...(assistant.value !== NOBODY && {
        central: JSON.parse(assistant.value) as Choice<CentralId>,
      }),
    }),
    setFleetSize,
    handle,
    refresh: async () => {
      settings = await window.drone.getSettings()
      await servers.refresh()
    },
  }
}

function createGroup(label: string, options: readonly (readonly [string, string])[]): HTMLElement {
  const group = create('optgroup')
  group.label = label
  group.disabled = options.length === 0
  group.append(...options.map(([value, text]) => createOption(value, text)))
  return group
}

