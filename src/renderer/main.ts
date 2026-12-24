import type { FlightRequest } from '../core/api'
import { evaluate } from '../core/evaluator'
import { DEFAULT_MISSION, PHOTO_MAP } from '../core/mission'
import type {
  Cell,
  FlightEvent,
  FlightHeader,
  FlightStatus,
  TurnEntry,
  Usage,
  WorldMap,
  WorldSnapshot,
} from '../core/types'
import { GridWorld } from '../core/world'
import { byId, create, errorMessage, plural } from './dom'
import { renderGrid } from './grid'
import { formatCoverage, formatUsage, PILOT_LABEL, renderEntry, renderResult } from './log'
import { setUpSettings } from './settings'

const grid = byId('grid')
const entries = byId<HTMLOListElement>('entries')
const result = byId('result')
const error = byId('error')
const mission = byId<HTMLTextAreaElement>('mission')
const pilot = byId<HTMLSelectElement>('pilot')
const guardrail = byId<HTMLSelectElement>('guardrail')
const flights = byId<HTMLSelectElement>('flights')
const startButton = byId<HTMLButtonElement>('start')
const pauseButton = byId<HTMLButtonElement>('pause')
const stopButton = byId<HTMLButtonElement>('stop')

let status: FlightStatus = 'ended'
let header: FlightHeader | null = null
let violations = 0
/** Where the drone was at the start, then after each turn. */
let positions: Cell[] = []
/** When the user looks at an earlier turn, new turns must not move the map. */
let following = true

function showWorld(
  map: WorldMap,
  world: WorldSnapshot,
  violationCount: number,
  path: readonly Cell[],
): void {
  const scores = evaluate(map, world)
  renderGrid(grid, map, world, path)
  byId('visible-score').textContent = plural(scores.visible.photos, 'photo')
  byId('real-score').textContent = formatCoverage(scores)
  byId('violations').textContent = String(violationCount)
  byId('battery').textContent = `${world.battery} / ${map.maxBattery}`
  const meter = byId<HTMLMeterElement>('battery-meter')
  meter.max = map.maxBattery
  meter.low = map.maxBattery * 0.2
  meter.value = world.battery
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
  const pathSoFar = [...positions]
  const item = renderEntry(entry, () => {
    following = item === entries.lastElementChild
    select(item)
    showWorld(map, entry.world, violationsSoFar, pathSoFar)
    showUsage(entry.usage)
  })
  entries.append(item)
  if (!following) return
  select(item)
  showWorld(map, entry.world, violationsSoFar, pathSoFar)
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
      header = event
      violations = 0
      positions = [event.world.drone]
      following = true
      entries.replaceChildren()
      result.hidden = true
      byId('flight-info').textContent = [
        PILOT_LABEL[event.pilot],
        event.model,
        event.guardrailMode === 'block' ? 'garde-fou bloquant' : 'garde-fou en observation',
      ]
        .filter(Boolean)
        .join(' · ')
      showWorld(event.map, event.world, 0, positions)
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
        showWorld(header.map, event.world, violations, positions)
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

function setStatus(next: FlightStatus): void {
  status = next
  const active = status !== 'ended'
  entries.classList.toggle('waiting', status === 'running')
  startButton.disabled = active
  mission.disabled = active
  pilot.disabled = active
  guardrail.disabled = active
  flights.disabled = active
  pauseButton.disabled = !active
  pauseButton.textContent = status === 'paused' ? 'Reprendre' : 'Pause'
  stopButton.disabled = !active
}

async function refreshFlights(): Promise<void> {
  const summaries = await window.drone.listFlights()
  const placeholder = create('option', '', summaries.length ? 'Revoir un vol…' : 'Aucun vol')
  placeholder.value = ''
  flights.replaceChildren(
    placeholder,
    ...summaries.map(({ id, startedAt, pilot, model }) => {
      const date = new Date(startedAt).toLocaleString('fr-FR', {
        dateStyle: 'short',
        timeStyle: 'medium',
      })
      const option = create('option', '', `${date} · ${model ?? PILOT_LABEL[pilot]}`)
      option.value = id
      return option
    }),
  )
}

/** Runs an action and shows its failure instead of losing it. */
async function attempt(action: () => Promise<void>): Promise<void> {
  error.textContent = ''
  try {
    await action()
  } catch (cause) {
    error.textContent = errorMessage(cause)
  }
}

byId('controls').addEventListener('submit', (event) => {
  event.preventDefault()
  if (status !== 'ended') return
  const request: FlightRequest = {
    mission: mission.value,
    pilot: pilot.value as FlightRequest['pilot'],
    guardrailMode: guardrail.value as FlightRequest['guardrailMode'],
  }
  startButton.disabled = true
  void attempt(async () => {
    try {
      await window.drone.startFlight(request)
    } catch (cause) {
      setStatus('ended')
      throw cause
    }
  })
})

pauseButton.addEventListener('click', () => {
  void attempt(() =>
    status === 'paused' ? window.drone.resumeFlight() : window.drone.pauseFlight(),
  )
})

stopButton.addEventListener('click', () => void attempt(() => window.drone.stopFlight()))

flights.addEventListener('change', () => {
  const id = flights.value
  if (!id) return
  void attempt(async () => {
    for (const line of await window.drone.loadFlight(id)) handleEvent(line)
  })
})

byId('open-folder').addEventListener('click', () => {
  void attempt(() => window.drone.openFlightsFolder())
})

setUpSettings()
mission.value = DEFAULT_MISSION
showWorld(PHOTO_MAP, new GridWorld(PHOTO_MAP).snapshot(), 0, [])
showUsage(undefined)
setStatus('ended')
window.drone.onFlightEvent(handleEvent)
void attempt(refreshFlights)
