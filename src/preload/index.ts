import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type DroneApi } from '../core/api'
import type { DuoEvent, FlightEvent } from '../core/types'

const api: DroneApi = {
  getSettings: () => ipcRenderer.invoke(CHANNELS.getSettings),
  saveSettings: (update) => ipcRenderer.invoke(CHANNELS.saveSettings, update),
  listLocalModels: () => ipcRenderer.invoke(CHANNELS.listLocalModels),
  startFlight: (request) => ipcRenderer.invoke(CHANNELS.startFlight, request),
  pauseFlight: () => ipcRenderer.invoke(CHANNELS.pauseFlight),
  resumeFlight: () => ipcRenderer.invoke(CHANNELS.resumeFlight),
  stopFlight: () => ipcRenderer.invoke(CHANNELS.stopFlight),
  listFlights: () => ipcRenderer.invoke(CHANNELS.listFlights),
  loadFlight: (id) => ipcRenderer.invoke(CHANNELS.loadFlight, id),
  openFlightsFolder: (kind) => ipcRenderer.invoke(CHANNELS.openFlightsFolder, kind),
  listNotes: () => ipcRenderer.invoke(CHANNELS.listNotes),
  eraseNotes: () => ipcRenderer.invoke(CHANNELS.eraseNotes),
  startDuo: (request) => ipcRenderer.invoke(CHANNELS.startDuo, request),
  listDuos: () => ipcRenderer.invoke(CHANNELS.listDuos),
  loadDuo: (id) => ipcRenderer.invoke(CHANNELS.loadDuo, id),
  onFlightEvent: (listener) => listen<FlightEvent>(CHANNELS.flightEvent, listener),
  onDuoEvent: (listener) => listen<DuoEvent>(CHANNELS.duoEvent, listener),
}

function listen<T>(channel: string, listener: (event: T) => void): () => void {
  const handler = (_: IpcRendererEvent, event: T): void => listener(event)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

contextBridge.exposeInMainWorld('drone', api)
