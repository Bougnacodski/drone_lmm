import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type DroneApi } from '../core/api'
import type { FlightEvent } from '../core/types'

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
  openFlightsFolder: () => ipcRenderer.invoke(CHANNELS.openFlightsFolder),
  listNotes: () => ipcRenderer.invoke(CHANNELS.listNotes),
  eraseNotes: () => ipcRenderer.invoke(CHANNELS.eraseNotes),
  onFlightEvent: (listener) => {
    const handler = (_: IpcRendererEvent, event: FlightEvent): void => listener(event)
    ipcRenderer.on(CHANNELS.flightEvent, handler)
    return () => ipcRenderer.off(CHANNELS.flightEvent, handler)
  },
}

contextBridge.exposeInMainWorld('drone', api)
