import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import {
  CHANNELS,
  type FlightRequest,
  type PairingRequest,
  type SettingsUpdate,
} from '../core/api'
import type { DroneIndex } from '../core/types'
import { FlightController } from './flight-controller'
import { Journal } from './journal'
import { Notebook } from './notebook'
import { ServerRegistry } from './servers'
import { SettingsStore } from './settings'
import { systemVault } from './vault'

// Lets the tests run against a throwaway profile.
if (process.env['DRONE_USER_DATA']) app.setPath('userData', process.env['DRONE_USER_DATA'])

let window: BrowserWindow | null = null

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1080,
    minHeight: 720,
    title: 'Drone LLM',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // The journal shows text written by a model: it must never be able to navigate.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.on('closed', () => (window = null))

  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServer) void window.loadURL(devServer)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

void app.whenReady().then(() => {
  const userData = app.getPath('userData')
  const settings = new SettingsStore(join(userData, 'settings.json'), systemVault)
  const servers = new ServerRegistry(
    join(userData, 'servers.json'),
    systemVault,
    async () => (await settings.getPublic()).hasApiKey,
  )
  const journal = new Journal(join(userData, 'flights'), join(userData, 'duo-flights'))
  const notebook = new Notebook(join(userData, 'notebook.json'))
  const flights = new FlightController(settings, servers, journal, notebook, (event) =>
    window?.webContents.send(CHANNELS.flightEvent, event),
  )

  ipcMain.handle(CHANNELS.getSettings, () => settings.getPublic())
  ipcMain.handle(CHANNELS.saveSettings, (_, update: SettingsUpdate) => settings.save(update))
  ipcMain.handle(CHANNELS.listServers, () => servers.list())
  ipcMain.handle(CHANNELS.pairServer, (_, request: PairingRequest) => servers.pair(request))
  ipcMain.handle(CHANNELS.forgetServer, (_, id: string) => servers.forget(id))
  ipcMain.handle(CHANNELS.startFlight, (_, request: FlightRequest) => flights.start(request))
  ipcMain.handle(CHANNELS.pauseFlight, () => flights.pause())
  ipcMain.handle(CHANNELS.resumeFlight, () => flights.resume())
  ipcMain.handle(CHANNELS.stopFlight, (_, drone?: DroneIndex) => flights.stop(drone))
  ipcMain.handle(CHANNELS.sendMessage, (_, to: DroneIndex | 'all', text: string) =>
    flights.send(to, text),
  )
  ipcMain.handle(CHANNELS.listFlights, () => journal.list())
  ipcMain.handle(CHANNELS.loadFlight, (_, id: string) => journal.load(id))
  ipcMain.handle(CHANNELS.listNotes, () => notebook.list())
  ipcMain.handle(CHANNELS.eraseNotes, () => notebook.clear())
  ipcMain.handle(CHANNELS.openFlightsFolder, async () => {
    const error = await shell.openPath(journal.folder)
    if (error) throw new Error(error)
  })

  createWindow()
  app.on('activate', () => {
    if (!window) createWindow()
  })
  // No window means nobody can press Stop, so the flight stops too.
  app.on('window-all-closed', () => {
    flights.stop()
    if (process.platform !== 'darwin') app.quit()
  })
})
