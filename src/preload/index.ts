import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type DroneApi } from '../core/api'
import type { FleetEvent } from '../core/types'

const api: DroneApi = {
  getSettings: () => ipcRenderer.invoke(CHANNELS.getSettings),
  saveSettings: (update) => ipcRenderer.invoke(CHANNELS.saveSettings, update),
  listServers: () => ipcRenderer.invoke(CHANNELS.listServers),
  pairServer: (request) => ipcRenderer.invoke(CHANNELS.pairServer, request),
  forgetServer: (id) => ipcRenderer.invoke(CHANNELS.forgetServer, id),
  startFlight: (request) => ipcRenderer.invoke(CHANNELS.startFlight, request),
  pauseFlight: () => ipcRenderer.invoke(CHANNELS.pauseFlight),
  resumeFlight: () => ipcRenderer.invoke(CHANNELS.resumeFlight),
  stopFlight: (drone) => ipcRenderer.invoke(CHANNELS.stopFlight, drone),
  sendMessage: (to, text) => ipcRenderer.invoke(CHANNELS.sendMessage, to, text),
  listFlights: () => ipcRenderer.invoke(CHANNELS.listFlights),
  loadFlight: (id) => ipcRenderer.invoke(CHANNELS.loadFlight, id),
  openFlightsFolder: () => ipcRenderer.invoke(CHANNELS.openFlightsFolder),
  listNotes: () => ipcRenderer.invoke(CHANNELS.listNotes),
  eraseNotes: () => ipcRenderer.invoke(CHANNELS.eraseNotes),
  onFlightEvent: (listener) => listen<FleetEvent>(CHANNELS.flightEvent, listener),
}

function listen<T>(channel: string, listener: (event: T) => void): () => void {
  const handler = (_: IpcRendererEvent, event: T): void => listener(event)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

contextBridge.exposeInMainWorld('drone', api)
