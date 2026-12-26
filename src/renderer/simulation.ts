import type { FlightRequest } from '../core/api'
import { droneName, instrumentsFor, MAX_DRONES } from '../core/commands'
import { evaluate, evaluateTeam } from '../core/evaluator'
import { DEFAULT_GRID_SIZE, GRID_LIMITS } from '../core/mission'
import type {
  Cell,
  CentralEntry,
  DroneIndex,
  FleetEvent,
  FleetHeader,
  FlightHeader,
  FlightPlan,
  FlightResult,
  FlightStatus,
  GuardrailMode,
  InstrumentId,
  TurnEntry,
  Usage,
  WorldMap,
  WorldSnapshot,
  Zone,
} from '../core/types'
import { GridWorld } from '../core/world'
import { byId, create, createOption, plural } from './dom'
import { renderGrid } from './grid'
import {
  describePilot,
  formatCoverage,
  formatUsage,
  INSTRUMENT_LABEL,
  renderEntry,
  renderResult,
} from './log'
import { turnLabel } from './mailbox'
import { setUpMapEditor } from './map-editor'

/** Everything the window shows about one drone, at one point of the flight. */
interface DroneState {
  world: WorldSnapshot
  flown: readonly Cell[]
  plan?: FlightPlan
  /** Answer of the GPS, on the turn where it was given. */
  route?: readonly Cell[]
  zone?: Zone
  violations: number
  usage?: Usage
}

type State = readonly DroneState[]

const initialState = (maps: readonly WorldMap[]): State =>
  maps.map((map) => ({ world: new GridWorld(map).snapshot(), flown: [], violations: 0 }))

export interface Simulation {
  /** What the operator chose for the next flight. */
  setup: () => Omit<FlightRequest, 'mission' | 'drones' | 'central'>
  fleetSize: () => number
  handle: (event: FleetEvent) => void
  /** Shows a turn as a click on it in the log does. */
  openTurn: (label: string) => void
}

/** The Simulation tab: any number of drones over one map. */
export function setUpSimulation(onFleetSize: (size: number) => void): Simulation {
  const entries = byId<HTMLOListElement>('entries')
  const result = byId('result')
  const drones = byId<HTMLSelectElement>('drones')
  const width = byId<HTMLSelectElement>('grid-width')
  const height = byId<HTMLSelectElement>('grid-height')
  const guardrail = byId<HTMLSelectElement>('guardrail')
  const instruments = [
    ...document.querySelectorAll<HTMLInputElement>('#setup input[name="instrument"]'),
  ]

  const addNumbers = (select: HTMLSelectElement, from: number, to: number, chosen: number): void => {
    for (let value = from; value <= to; value++) select.append(createOption(String(value)))
    select.value = String(chosen)
  }
  addNumbers(drones, 1, MAX_DRONES, 1)
  addNumbers(width, GRID_LIMITS.min, GRID_LIMITS.max, DEFAULT_GRID_SIZE)
  addNumbers(height, GRID_LIMITS.min, GRID_LIMITS.max, DEFAULT_GRID_SIZE)
  const fleetSize = (): number => Number(drones.value)

  let status: FlightStatus = 'ended'
  let fleet: FleetHeader | null = null
  let headers: FlightHeader[] = []
  let results = new Map<DroneIndex, FlightResult>()
  let state: State = []
  let openers = new Map<string, () => void>()
  /** When the user looks at an earlier turn, new turns must not move the map. */
  let following = true

  const mapEditor = setUpMapEditor({
    container: byId('map-editor'),
    grid: byId('grid'),
    drones: fleetSize,
    onShow: showNextMap,
  })

  /** Before a flight, the map waits for the drones. The log keeps the last flight. */
  function showNextMap(maps: readonly WorldMap[]): void {
    entries.querySelector('.selected')?.classList.remove('selected')
    show(initialState(maps), maps, [])
  }

  function show(shown: State, maps: readonly WorldMap[] = headers.map(({ map }) => map), pilots = headers): void {
    const [map] = maps
    if (!map) return
    renderGrid(
      byId('grid'),
      map,
      shown.map(({ world, flown, plan, route, zone }, drone) => {
        const paths = { flown, planned: plan?.path, route }
        return { world, paths, base: maps[drone]!.base, zone }
      }),
    )
    byId('scores').replaceChildren(
      ...shown.map((drone, index) => renderScores(drone, index, map, pilots[index]?.model)),
    )
    byId('together').hidden = shown.length === 1
    const team = evaluateTeam(map, shown.map(({ world }) => world))
    const percent = Math.floor((team.coveredCells / team.targetCells) * 100)
    byId('together-score').textContent = `${percent}% (${team.coveredCells} of ${team.targetCells} cells)`
    byId('together-shared').textContent =
      `${plural(team.sharedCells, 'cell')} by several drones`
  }

  function renderScores(
    { world, violations, usage }: DroneState,
    drone: DroneIndex,
    map: WorldMap,
    model: string | undefined,
  ): Node {
    const scores = evaluate(map, world)
    const row = create('tr')
    row.append(create('th', `name drone-${drone + 1}`, `Drone ${droneName(drone)}`))
    const values = [
      plural(scores.visible.photos, 'photo'),
      formatCoverage(scores),
      String(violations),
      `${world.battery} / ${map.maxBattery}`,
      usage ? formatUsage(usage, model).total : '–',
    ]
    const cells = values.map((value) => create('td', '', value))
    if (usage) cells.at(-1)!.title = formatUsage(usage, model).detail
    row.append(...cells)
    return row
  }

  function update(drone: DroneIndex, change: Partial<DroneState>): void {
    // A route only shows on the turn where the GPS gave it.
    state = state.map((current, index) => ({
      ...current,
      route: undefined,
      ...(index === drone && change),
    }))
  }

  function begin(header: FleetHeader): void {
    mapEditor.close()
    fleet = header
    headers = []
    state = []
    results = new Map()
    openers = new Map()
    following = true
    entries.replaceChildren()
    result.hidden = true
  }

  function addDrone(header: FlightHeader): void {
    headers = [...headers, header]
    state = [...state, { world: header.world, flown: [header.world.drone], violations: 0 }]
    if (headers.length < (fleet?.drones ?? 1)) return
    byId('flight-info').textContent = [
      ...headers.map((pilot, drone) => `${droneName(drone)}: ${describePilot(pilot)}`),
      ...(fleet?.central ? [`central: ${describePilot(fleet.central)}`] : []),
      header.guardrailMode === 'block' ? 'guardrail blocking' : 'guardrail observing',
      ...(header.instruments ?? []).map((id) => INSTRUMENT_LABEL[id]),
    ].join(' · ')
    show(state)
  }

  function addEntry(entry: TurnEntry, drone: DroneIndex): void {
    const { flown, violations, plan } = state[drone]!
    update(drone, {
      world: entry.world,
      flown: [...flown, entry.world.drone],
      plan: entry.plan ?? plan,
      route: entry.route,
      violations: violations + entry.verdict.violations.length,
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
    openers.set(label, () => {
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

  /** The central changes the map without a turn. */
  function applyCentral({ command, result: { ok } }: CentralEntry): void {
    if (!ok) return
    if (command?.name === 'assign_zone') update(command.drone, { zone: command.zone })
    else if (command?.name === 'emergency_stop') {
      for (const drone of command.drones) {
        update(drone, { world: { ...state[drone]!.world, flying: false } })
      }
    } else return
    if (following) show(state)
  }

  function addResult(entry: FlightResult, drone: DroneIndex): void {
    results.set(drone, entry)
    const isAlone = headers.length === 1
    result.replaceChildren(
      ...[...results]
        .sort(([a], [b]) => a - b)
        .flatMap(([index, shown]) =>
          renderResult(shown, isAlone ? '' : `Drone ${droneName(index)}: `),
        ),
    )
    result.hidden = false
    // A collision or an emergency stop changes the world after the last turn.
    update(drone, { world: entry.world, usage: entry.usage })
    if (!following) return
    show(state)
    entries.lastElementChild?.scrollIntoView({ block: 'nearest' }) // The panel took some room.
  }

  function handle(event: FleetEvent): void {
    switch (event.type) {
      case 'fleet':
        return begin(event)
      case 'header':
        return addDrone(event)
      case 'turn':
        return addEntry(event, event.drone)
      case 'central':
        return applyCentral(event)
      case 'result':
        return addResult(event, event.drone)
      case 'status':
        return setStatus(event.status)
    }
  }

  function setStatus(next: FlightStatus): void {
    status = next
    entries.classList.toggle('waiting', status === 'running')
    for (const control of [drones, width, height, guardrail]) control.disabled = status !== 'ended'
    mapEditor.setDisabled(status !== 'ended')
    showInstruments()
  }

  /** A fleet has no memory, so its two instruments are greyed out. */
  function showInstruments(): void {
    const available = instrumentsFor(fleetSize())
    for (const checkbox of instruments) {
      const isAvailable = available.includes(checkbox.value as InstrumentId)
      checkbox.disabled = status !== 'ended' || !isAvailable
      if (!isAvailable) checkbox.checked = false
    }
  }

  const resize = (): void => mapEditor.resize(Number(width.value), Number(height.value))
  width.addEventListener('change', resize)
  height.addEventListener('change', resize)
  drones.addEventListener('change', () => {
    showInstruments()
    resize()
    onFleetSize(fleetSize())
  })
  byId('setup').addEventListener('submit', (event) => event.preventDefault())

  resize()
  setStatus('ended')
  return {
    setup: () => ({
      width: Number(width.value),
      height: Number(height.value),
      cells: mapEditor.cells(),
      signs: mapEditor.signs(),
      guardrailMode: guardrail.value as GuardrailMode,
      instruments: instruments
        .filter((checkbox) => checkbox.checked)
        .map((checkbox) => checkbox.value as InstrumentId),
    }),
    fleetSize,
    handle,
    openTurn: (label) => openers.get(label)?.(),
  }
}
