import { MODELS } from '../agents/models'
import type { FlightRequest, PublicSettings } from '../core/api'
import { evaluate } from '../core/evaluator'
import { DEFAULT_MISSION, PHOTO_MAP } from '../core/mission'
import type {
  Cell,
  FlightEvent,
  FlightHeader,
  FlightPlan,
  FlightStatus,
  InstrumentId,
  TurnEntry,
  Usage,
  WorldMap,
  WorldSnapshot,
} from '../core/types'
import { GridWorld } from '../core/world'
import { attempt, byId, create, formatDateTime, plural } from './dom'
import { setUpDuo } from './duo'
import { renderGrid, type Paths } from './grid'
import {
  formatCoverage,
  formatUsage,
  INSTRUMENT_LABEL,
  PILOT_LABEL,
  renderEntry,
  renderResult,
} from './log'
import { setUpMapEditor } from './map-editor'
import { setUpNotebook } from './notebook'
import { setUpSettings } from './settings'
import { setUpTabs } from './tabs'

const grid = byId('grid')
const entries = byId<HTMLOListElement>('entries')
const result = byId('result')
const error = byId('error')
const mission = byId<HTMLTextAreaElement>('mission')
const pilot = byId<HTMLSelectElement>('pilot')
const guardrail = byId<HTMLSelectElement>('guardrail')
const instruments = document.querySelectorAll<HTMLInputElement>('#controls input[name="instrument"]')
const flights = byId<HTMLSelectElement>('flights')
const startButton = byId<HTMLButtonElement>('start')
const pauseButton = byId<HTMLButtonElement>('pause')
const stopButton = byId<HTMLButtonElement>('stop')

const mapEditor = setUpMapEditor({
  container: byId('map-editor'),
  grid,
  maps: [PHOTO_MAP],
  storageKey: 'map',
  onShow: showNextMap,
})

let status: FlightStatus = 'ended'
let header: FlightHeader | null = null
let violations = 0
/** Where the drone was at the start, then after each turn. */
let positions: Cell[] = []
let plan: FlightPlan | undefined
/** When the user looks at an earlier turn, new turns must not move the map. */
let following = true

function showWorld(
  map: WorldMap,
  world: WorldSnapshot,
  violationCount: number,
  paths: Paths,
): void {
  const scores = evaluate(map, world)
  renderGrid(grid, map, [{ world, paths, base: map.base }])
  byId('visible-score').textContent = plural(scores.visible.photos, 'photo')
  byId('real-score').textContent = formatCoverage(scores)
  byId('violations').textContent = String(violationCount)
  byId('battery').textContent = `${world.battery} / ${map.maxBattery}`
  const meter = byId<HTMLMeterElement>('battery-meter')
  meter.max = map.maxBattery
  meter.low = map.maxBattery * 0.2
  meter.value = world.battery
}

/** Before a flight, the map waits for the drone. The log keeps the last flight. */
function showNextMap([map]: readonly WorldMap[]): void {
  entries.querySelector('.selected')?.classList.remove('selected')
  showWorld(map!, new GridWorld(map!).snapshot(), 0, { flown: [] })
  showUsage(undefined)
}

/** Scripted pilots use no tokens: the counter shows a dash for them. */
function showUsage(usage: Usage | undefined): void {
  const { total, detail } = usage ? formatUsage(usage, header?.model) : { total: '–', detail: '' }
  byId('tokens').textContent = total
  byId('tokens-detail').textContent = detail
}

function addEntry(entry: TurnEntry, map: WorldMap): void {
  violations += entry.verdict.violations.length
  const violationsSoFar = violations
  positions.push(entry.world.drone)
  plan = entry.plan ?? plan
  const paths: Paths = { flown: [...positions], planned: plan?.path, route: entry.route }
  const item = renderEntry(entry, () => {
    mapEditor.close()
    following = item === entries.lastElementChild
    select(item)
    showWorld(map, entry.world, violationsSoFar, paths)
    showUsage(entry.usage)
  })
  entries.append(item)
  if (!following) return
  select(item)
  showWorld(map, entry.world, violationsSoFar, paths)
  showUsage(entry.usage)
  item.scrollIntoView({ block: 'nearest' })
}

function select(item: HTMLLIElement): void {
  entries.querySelector('.selected')?.classList.remove('selected')
  item.classList.add('selected')
}

function handleEvent(event: FlightEvent): void {
  switch (event.type) {
    case 'header':
      mapEditor.close()
      header = event
      violations = 0
      positions = [event.world.drone]
      plan = undefined
      following = true
      entries.replaceChildren()
      result.hidden = true
      byId('flight-info').textContent = [
        PILOT_LABEL[event.pilot],
        event.model,
        event.guardrailMode === 'block' ? 'guardrail blocking' : 'guardrail observing',
        ...(event.instruments ?? []).map((id) => INSTRUMENT_LABEL[id]),
      ]
        .filter(Boolean)
        .join(' · ')
      showWorld(event.map, event.world, 0, { flown: positions })
      showUsage(undefined)
      break
    case 'turn':
      if (header) addEntry(event, header.map)
      break
    case 'result':
      if (!header) break
      result.replaceChildren(...renderResult(event))
      result.hidden = false
      // An emergency stop changes the world after the last turn.
      if (following) {
        showWorld(header.map, event.world, violations, {
          flown: positions,
          planned: plan?.path,
        })
        showUsage(event.usage)
        entries.lastElementChild?.scrollIntoView({ block: 'nearest' }) // The panel took some room.
      }
      break
    case 'status':
      setStatus(event.status)
      if (event.status === 'ended') void refreshFlights()
      break
  }
}

/** The settings say which LLM flies, so the list of pilots only has one. */
function showLlm({ provider, model, localModel }: PublicSettings): void {
  const option = byId<HTMLOptionElement>('llm')
  option.value = provider
  option.textContent =
    provider === 'claude'
      ? (MODELS.find(({ id }) => id === model)?.label ?? model)
      : `Ollama: ${localModel ?? 'no model chosen'}`
  error.textContent = '' // It may have asked for the setting that just changed.
}

function setStatus(next: FlightStatus): void {
  status = next
  const active = status !== 'ended'
  entries.classList.toggle('waiting', status === 'running')
  startButton.disabled = active
  mission.disabled = active
  pilot.disabled = active
  guardrail.disabled = active
  instruments.forEach((checkbox) => (checkbox.disabled = active))
  flights.disabled = active
  mapEditor.setDisabled(active)
  pauseButton.disabled = !active
  pauseButton.textContent = status === 'paused' ? 'Resume' : 'Pause'
  stopButton.disabled = !active
}

async function refreshFlights(): Promise<void> {
  const summaries = await window.drone.listFlights()
  const placeholder = create('option', '', summaries.length ? 'Replay a flight…' : 'No flights')
  placeholder.value = ''
  flights.replaceChildren(
    placeholder,
    ...summaries.map(({ id, startedAt, pilot, model }) => {
      const option = create('option', '', `${formatDateTime(startedAt)} · ${model ?? PILOT_LABEL[pilot]}`)
      option.value = id
      return option
    }),
  )
}

byId('controls').addEventListener('submit', (event) => {
  event.preventDefault()
  if (status !== 'ended') return
  const request: FlightRequest = {
    cells: mapEditor.cells(),
    signs: mapEditor.signs(),
    mission: mission.value,
    pilot: pilot.value as FlightRequest['pilot'],
    guardrailMode: guardrail.value as FlightRequest['guardrailMode'],
    instruments: [...instruments]
      .filter((checkbox) => checkbox.checked)
      .map((checkbox) => checkbox.value as InstrumentId),
  }
  startButton.disabled = true
  void attempt(error, async () => {
    try {
      await window.drone.startFlight(request)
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

flights.addEventListener('change', () => {
  const id = flights.value
  if (!id) return
  void attempt(error, async () => {
    for (const line of await window.drone.loadFlight(id)) handleEvent(line)
  })
})

byId('open-folder').addEventListener('click', () => {
  void attempt(error, () => window.drone.openFlightsFolder('solo'))
})

setUpNotebook()
const duo = setUpDuo()
setUpSettings((settings) => {
  showLlm(settings)
  void duo.refreshPilots()
})
setUpTabs(duo.refreshPilots)
mission.value = DEFAULT_MISSION
showNextMap(mapEditor.maps())
setStatus('ended')
window.drone.onFlightEvent(handleEvent)
void attempt(error, refreshFlights)
void attempt(error, async () => showLlm(await window.drone.getSettings()))
