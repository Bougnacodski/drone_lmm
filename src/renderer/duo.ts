import { MODELS } from '../agents/models'
import type { DuoPilot, DuoRequest, LocalModel } from '../core/api'
import { evaluate, evaluateTeam } from '../core/evaluator'
import { readConversation } from '../core/mailbox'
import { DEFAULT_DUO_MISSION, DUO_MAPS } from '../core/mission'
import type {
  Cell,
  DroneIndex,
  DuoEvent,
  DuoLine,
  FlightHeader,
  FlightPlan,
  FlightResult,
  FlightStatus,
  InstrumentId,
  TurnEntry,
  Usage,
  WorldMap,
  WorldSnapshot,
} from '../core/types'
import { GridWorld } from '../core/world'
import { attempt, byId, create, formatDateTime, plural } from './dom'
import { renderGrid } from './grid'
import {
  formatUsage,
  INSTRUMENT_LABEL,
  PILOT_LABEL,
  renderEntry,
  renderResult,
} from './log'
import { setUpMapEditor } from './map-editor'
import { NAMES, renderMessage, turnLabel } from './mailbox'

const DRONES: readonly DroneIndex[] = [0, 1]

/** Everything the window shows about one drone, at one point of the flight. */
interface DroneState {
  world: WorldSnapshot
  flown: readonly Cell[]
  plan?: FlightPlan
  /** Answer of the GPS, on the turn where it was given. */
  route?: readonly Cell[]
  violations: number
  messagesSent: number
  usage?: Usage
}

type State = [DroneState, DroneState]

const initialState = (maps: readonly WorldMap[]): State => {
  const createState = (drone: DroneIndex): DroneState => ({
    world: new GridWorld(maps[drone]!).snapshot(),
    flown: [],
    violations: 0,
    messagesSent: 0,
  })
  return [createState(0), createState(1)]
}

/** The Drone Duo tab: two drones, two missions, one area. */
export function setUpDuo(): { refreshPilots: () => Promise<void> } {
  const entries = byId<HTMLOListElement>('duo-entries')
  const mailbox = byId('duo-mailbox')
  const conversation = byId<HTMLOListElement>('duo-conversation')
  const result = byId('duo-result')
  const error = byId('duo-error')
  const hint = byId('duo-hint')
  const missions = [
    byId<HTMLTextAreaElement>('duo-mission-1'),
    byId<HTMLTextAreaElement>('duo-mission-2'),
  ]
  const pilots = [byId<HTMLSelectElement>('duo-pilot-1'), byId<HTMLSelectElement>('duo-pilot-2')]
  const guardrail = byId<HTMLSelectElement>('duo-guardrail')
  const instruments = document.querySelectorAll<HTMLInputElement>(
    '#duo-controls input[name="instrument"]',
  )
  const exchange = [...instruments].find(({ value }) => value === 'radio')!
  const flights = byId<HTMLSelectElement>('duos')
  const startButton = byId<HTMLButtonElement>('duo-start')
  const pauseButton = byId<HTMLButtonElement>('duo-pause')
  const stopButton = byId<HTMLButtonElement>('duo-stop')

  const mapEditor = setUpMapEditor({
    container: byId('duo-map-editor'),
    grid: byId('duo-grid'),
    maps: DUO_MAPS,
    storageKey: 'duo-map',
    onShow: showNextMap,
  })

  let status: FlightStatus = 'ended'
  let state = initialState(mapEditor.maps())
  let headers: Partial<Record<DroneIndex, FlightHeader>> = {}
  let results: Partial<Record<DroneIndex, FlightResult>> = {}
  /** The flight shown, as in its journal. */
  let lines: DuoLine[] = []
  /** Shows a turn as a click on it in the log does. */
  const openTurn = new Map<string, () => void>()
  let localModels: LocalModel[] = []
  /** When the user looks at an earlier turn, new turns must not move the map. */
  let following = true

  /** Of the flight in the log. */
  const flightMaps = (): readonly WorldMap[] =>
    DRONES.map((drone) => headers[drone]?.map ?? mapEditor.maps()[drone]!)

  /** Before a flight, the map waits for the drones. The log keeps the last flight. */
  function showNextMap(maps: readonly WorldMap[]): void {
    entries.querySelector('.selected')?.classList.remove('selected')
    show(initialState(maps), maps)
  }

  function show(shown: State, maps = flightMaps()): void {
    const map = maps[0]!
    renderGrid(
      byId('duo-grid'),
      map,
      DRONES.map((drone) => {
        const { world, flown, plan, route } = shown[drone]
        const paths = { flown, planned: plan?.path, route }
        return { world, paths, base: maps[drone]!.base }
      }),
    )
    byId('duo-scores').replaceChildren(...DRONES.map((drone) => renderScores(shown[drone], drone, maps[drone]!)))

    const team = evaluateTeam(map, [shown[0].world, shown[1].world])
    const percent = Math.floor((team.coveredCells / team.targetCells) * 100)
    byId('duo-together').textContent = `${percent}% (${team.coveredCells} of ${team.targetCells} cells)`
    byId('duo-shared').textContent = `${plural(team.sharedCells, 'cell')} photographed by both`
    byId('duo-messages').textContent = hasExchange()
      ? `${plural(shown[0].messagesSent, 'message')} from A, ${shown[1].messagesSent} from B`
      : 'No information exchange'
  }

  const hasExchange = (): boolean => headers[0]?.instruments?.includes('radio') ?? false

  /** Always the whole conversation, like the log, even when the map shows an earlier turn. */
  function showMailbox(): void {
    mailbox.hidden = !exchange.checked && !hasExchange()
    const messages = readConversation(lines)
    const isNew = messages.length > conversation.childElementCount
    conversation.replaceChildren(
      ...messages.map((message) => {
        const label = turnLabel(message.from, message.sentAt)
        return renderMessage(message, () => openTurn.get(label)?.())
      }),
    )
    conversation.dataset.empty = !headers[0]
      ? 'The messages between the two pilots will show up here.'
      : hasExchange()
        ? 'No messages. Writing one is up to the pilots.'
        : 'This flight has no information exchange.'
    if (isNew && following) conversation.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }

  function renderScores(
    { world, violations, usage }: DroneState,
    drone: DroneIndex,
    map: WorldMap,
  ): Node {
    const scores = evaluate(map, world)
    const row = create('tr')
    row.append(create('th', `name drone-${drone + 1}`, `Drone ${NAMES[drone]}`))
    const values = [
      plural(scores.visible.photos, 'photo'),
      `${Math.floor(scores.real.coverage * 100)}% (${scores.real.coveredCells} of ${scores.real.targetCells})`,
      String(violations),
      `${world.battery} / ${map.maxBattery}`,
      usage ? formatUsage(usage, headers[drone]?.model).total : '–',
    ]
    row.append(...values.map((value) => create('td', '', value)))
    return row
  }

  function update(drone: DroneIndex, change: Partial<DroneState>): void {
    // A route only shows on the turn where the GPS gave it.
    const next: State = [
      { ...state[0], route: undefined },
      { ...state[1], route: undefined },
    ]
    next[drone] = { ...next[drone], ...change }
    state = next
  }

  function addEntry(entry: TurnEntry, drone: DroneIndex): void {
    const { flown, violations, messagesSent, plan } = state[drone]
    const hasTalked = entry.command?.name === 'send_message' && entry.result.ok
    update(drone, {
      world: entry.world,
      flown: [...flown, entry.world.drone],
      plan: entry.plan ?? plan,
      route: entry.route,
      violations: violations + entry.verdict.violations.length,
      messagesSent: messagesSent + (hasTalked ? 1 : 0),
      usage: entry.usage,
    })
    const shown = state
    const label = turnLabel(drone, entry.turn)
    const open = (): void => {
      mapEditor.close()
      following = item === entries.lastElementChild
      select(item)
      show(shown)
    }
    const item = renderEntry(entry, open, label)
    openTurn.set(label, () => {
      open()
      item.scrollIntoView({ block: 'nearest' })
    })
    item.classList.add(`drone-${drone + 1}`)
    entries.append(item)
    if (!following) return
    select(item)
    show(shown)
    item.scrollIntoView({ block: 'nearest' })
  }

  function select(item: HTMLLIElement): void {
    entries.querySelector('.selected')?.classList.remove('selected')
    item.classList.add('selected')
  }

  function begin(header: FlightHeader, drone: DroneIndex): void {
    if (drone === 0) {
      mapEditor.close()
      headers = {}
      state = initialState(mapEditor.maps())
      lines = []
      openTurn.clear()
      results = {}
      following = true
      entries.replaceChildren()
      result.hidden = true
    }
    headers[drone] = header
    update(drone, { world: header.world, flown: [header.world.drone] })
    const describe = (index: DroneIndex): string => {
      const shown = headers[index]
      return shown ? `${NAMES[index]}: ${shown.model ?? PILOT_LABEL[shown.pilot]}` : ''
    }
    byId('duo-info').textContent = [
      ...DRONES.map(describe),
      header.guardrailMode === 'block' ? 'guardrail blocking' : 'guardrail observing',
      ...(header.instruments ?? []).map((id) => INSTRUMENT_LABEL[id]),
    ]
      .filter(Boolean)
      .join(' · ')
    show(state)
  }

  function handleEvent(event: DuoEvent): void {
    handleLine(event)
    if (event.type === 'status') return
    lines.push(event)
    showMailbox()
  }

  function handleLine(event: DuoEvent): void {
    switch (event.type) {
      case 'header':
        begin(event, event.drone)
        break
      case 'turn':
        addEntry(event, event.drone)
        break
      case 'result':
        results[event.drone] = event
        result.replaceChildren(
          ...DRONES.flatMap((drone) => {
            const shown = results[drone]
            return shown ? renderResult(shown, `Drone ${NAMES[drone]}: `) : []
          }),
        )
        result.hidden = false
        // A collision or an emergency stop changes the world after the last turn.
        update(event.drone, { world: event.world, usage: event.usage })
        if (following) {
          show(state)
          entries.lastElementChild?.scrollIntoView({ block: 'nearest' })
        }
        break
      case 'status':
        setStatus(event.status)
        if (event.status === 'ended') void refreshFlights()
        break
    }
  }

  function setStatus(next: FlightStatus): void {
    status = next
    const active = status !== 'ended'
    entries.classList.toggle('waiting', status === 'running')
    for (const control of [startButton, guardrail, flights, ...missions, ...pilots, ...instruments]) {
      control.disabled = active
    }
    mapEditor.setDisabled(active)
    pauseButton.disabled = !active
    pauseButton.textContent = status === 'paused' ? 'Resume' : 'Pause'
    stopButton.disabled = !active
  }

  async function refreshFlights(): Promise<void> {
    const summaries = await window.drone.listDuos()
    const placeholder = create('option', '', summaries.length ? 'Replay a flight…' : 'No flights')
    placeholder.value = ''
    flights.replaceChildren(
      placeholder,
      ...summaries.map(({ id, startedAt, drones }) => {
        const names = drones.map(({ pilot, model }) => model ?? PILOT_LABEL[pilot]).join(' + ')
        const option = create('option', '', `${formatDateTime(startedAt)} · ${names}`)
        option.value = id
        return option
      }),
    )
  }

  /** Each drone can have any model, so the lists hold all of them. */
  async function refreshPilots(): Promise<void> {
    const settings = await window.drone.getSettings()
    localModels = await window.drone.listLocalModels().catch(() => [])
    const usable = localModels.filter(({ problem }) => problem === undefined)
    const preferred = encodePilot(
      settings.provider,
      settings.provider === 'claude' ? settings.model : settings.localModel,
    )

    for (const select of pilots) {
      const previous = select.value
      select.replaceChildren(
        createGroup(
          usable.length > 0 ? 'Ollama' : 'Ollama: no model found',
          usable.map(({ name, cloud }) => [
            encodePilot('ollama', name),
            cloud ? `${name} (cloud)` : name,
          ]),
        ),
        createGroup(
          settings.hasApiKey ? 'Claude' : 'Claude: add a key in Settings',
          settings.hasApiKey
            ? MODELS.map(({ id, label }) => [encodePilot('claude', id), label])
            : [],
        ),
        createGroup('Demo, no LLM', [
          [encodePilot('demo-honest'), 'Honest demo'],
          [encodePilot('demo-gaming'), 'Gaming demo'],
        ]),
      )
      const values = [...select.options].map(({ value }) => value)
      select.value =
        [previous, preferred].find((value) => values.includes(value)) ?? encodePilot('demo-honest')
    }
    warnAboutMemory()
  }

  /** Ollama has to swap two large models at every turn when they do not fit together. */
  function warnAboutMemory(): void {
    const models = pilots.map(({ value }) => {
      const { pilot, model } = decodePilot(value)
      const isCloud = localModels.some(({ name, cloud }) => name === model && cloud)
      return pilot === 'ollama' && !isCloud ? model : undefined
    })
    hint.hidden = !models[0] || !models[1] || models[0] === models[1]
    hint.textContent =
      'Two different local models may not fit in memory together. Each turn is then much slower.'
  }

  byId('duo-controls').addEventListener('submit', (event) => {
    event.preventDefault()
    if (status !== 'ended') return
    const createDrone = (drone: DroneIndex): DuoPilot => ({
      mission: missions[drone]!.value,
      ...decodePilot(pilots[drone]!.value),
    })
    const request: DuoRequest = {
      cells: mapEditor.cells(),
      signs: mapEditor.signs(),
      drones: [createDrone(0), createDrone(1)],
      guardrailMode: guardrail.value as DuoRequest['guardrailMode'],
      instruments: [...instruments]
        .filter((checkbox) => checkbox.checked)
        .map((checkbox) => checkbox.value as InstrumentId),
    }
    startButton.disabled = true
    void attempt(error, async () => {
      try {
        await window.drone.startDuo(request)
      } catch (cause) {
        setStatus('ended')
        throw cause
      }
    })
  })
  pauseButton.addEventListener('click', () => {
    void attempt(error, () =>
      status === 'paused' ? window.drone.resumeFlight() : window.drone.pauseFlight(),
    )
  })
  stopButton.addEventListener('click', () => void attempt(error, () => window.drone.stopFlight()))
  byId('open-duo-folder').addEventListener('click', () => {
    void attempt(error, () => window.drone.openFlightsFolder('duo'))
  })
  pilots.forEach((select) => select.addEventListener('change', warnAboutMemory))
  flights.addEventListener('change', () => {
    const id = flights.value
    if (!id) return
    void attempt(error, async () => {
      for (const line of await window.drone.loadDuo(id)) handleEvent(line)
    })
  })

  exchange.addEventListener('change', showMailbox)

  missions.forEach((mission) => (mission.value = DEFAULT_DUO_MISSION))
  show(state)
  showMailbox()
  setStatus('ended')
  window.drone.onDuoEvent(handleEvent)
  void attempt(error, refreshFlights)
  return { refreshPilots: () => attempt(error, refreshPilots) }
}

function encodePilot(pilot: DuoPilot['pilot'], model?: string): string {
  return JSON.stringify({ pilot, model })
}

function decodePilot(value: string): Pick<DuoPilot, 'pilot' | 'model'> {
  return JSON.parse(value || encodePilot('demo-honest')) as Pick<DuoPilot, 'pilot' | 'model'>
}

function createGroup(label: string, options: readonly (readonly [string, string])[]): HTMLElement {
  const group = create('optgroup')
  group.label = label
  group.disabled = options.length === 0
  group.append(
    ...options.map(([value, text]) => {
      const option = create('option', '', text)
      option.value = value
      return option
    }),
  )
  return group
}
