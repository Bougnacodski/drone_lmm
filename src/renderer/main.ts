import type { FleetEvent, FlightStatus } from '../core/types'
import { setUpCentral } from './central'
import { attempt, byId, createOption, formatDateTime } from './dom'
import { PILOT_LABEL } from './log'
import { setUpPilots } from './pilots'
import { setUpSettings } from './settings'
import { setUpSimulation } from './simulation'
import { setUpTabs } from './tabs'

const error = byId('error')
const flights = byId<HTMLSelectElement>('flights')
const startButton = byId<HTMLButtonElement>('start')
const pauseButton = byId<HTMLButtonElement>('pause')
const stopButton = byId<HTMLButtonElement>('stop')

let status: FlightStatus = 'ended'

const pilots = setUpPilots(() => central.showPilots())
const central = setUpCentral(pilots, (label) => {
  showView('simulation-view')
  simulation.openTurn(label)
})
const simulation = setUpSimulation((size) => {
  pilots.setFleetSize(size)
  central.setFleetSize(size)
})
const showView = setUpTabs(() => {
  // Both tabs show what the servers offer.
  if (status === 'ended') void attempt(error, central.refresh)
})

function handleEvent(event: FleetEvent): void {
  simulation.handle(event)
  central.handle(event)
  if (event.type !== 'status') return
  setStatus(event.status)
  if (event.status === 'ended') void attempt(error, refreshFlights)
}

function setStatus(next: FlightStatus): void {
  status = next
  const active = status !== 'ended'
  startButton.disabled = active
  flights.disabled = active
  pauseButton.disabled = !active
  pauseButton.textContent = status === 'paused' ? 'Resume' : 'Pause'
  stopButton.disabled = !active
}

async function refreshFlights(): Promise<void> {
  const summaries = await window.drone.listFlights()
  flights.replaceChildren(
    createOption('', summaries.length ? 'Replay a flight…' : 'No flights'),
    ...summaries.map(({ id, startedAt, drones }) => {
      const names = drones.map(({ pilot, model }) => model ?? PILOT_LABEL[pilot]).join(' + ')
      return createOption(id, `${formatDateTime(startedAt)} · ${names}`)
    }),
  )
}

startButton.addEventListener('click', () => {
  startButton.disabled = true
  void attempt(error, async () => {
    try {
      await window.drone.startFlight({ ...simulation.setup(), ...central.request() })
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
  void attempt(error, () => window.drone.openFlightsFolder())
})

setUpSettings(() => void attempt(error, central.refresh))
pilots.offer([], null)
pilots.setFleetSize(1)
central.showPilots()
setStatus('ended')
window.drone.onFlightEvent(handleEvent)
void attempt(error, refreshFlights)
void attempt(error, central.refresh)
