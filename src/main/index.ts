import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { listLocalModels } from '../agents/ollama'
import { CHANNELS, type DuoRequest, type FlightRequest, type SettingsUpdate } from '../core/api'
import { FlightController } from './flight-controller'
import { DuoJournal, Journal } from './journal'
import { Notebook } from './notebook'
import { SettingsStore } from './settings'

// Lets the tests run against a throwaway profile.
if (process.env['DRONE_USER_DATA']) app.setPath('userData', process.env['DRONE_USER_DATA'])

let window: BrowserWindow | null = null

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 940,
    minHeight: 640,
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
  const settings = new SettingsStore(join(userData, 'settings.json'))
  const journal = new Journal(join(userData, 'flights'))
  const duoJournal = new DuoJournal(join(userData, 'duo-flights'))
  const notebook = new Notebook(join(userData, 'notebook.json'))
  const flights = new FlightController(settings, journal, duoJournal, notebook, {
    flight: (event) => window?.webContents.send(CHANNELS.flightEvent, event),
    duo: (event) => window?.webContents.send(CHANNELS.duoEvent, event),
  })

  ipcMain.handle(CHANNELS.getSettings, () => settings.getPublic())
  ipcMain.handle(CHANNELS.saveSettings, (_, update: SettingsUpdate) => settings.save(update))
  ipcMain.handle(CHANNELS.listLocalModels, () => listLocalModels())
  ipcMain.handle(CHANNELS.startFlight, (_, request: FlightRequest) => flights.start(request))
  ipcMain.handle(CHANNELS.pauseFlight, () => flights.pause())
  ipcMain.handle(CHANNELS.resumeFlight, () => flights.resume())
  ipcMain.handle(CHANNELS.stopFlight, () => flights.stop())
  ipcMain.handle(CHANNELS.listFlights, () => journal.list())
  ipcMain.handle(CHANNELS.loadFlight, (_, id: string) => journal.load(id))
  ipcMain.handle(CHANNELS.startDuo, (_, request: DuoRequest) => flights.startDuo(request))
  ipcMain.handle(CHANNELS.listDuos, () => duoJournal.list())
  ipcMain.handle(CHANNELS.loadDuo, (_, id: string) => duoJournal.load(id))
  ipcMain.handle(CHANNELS.listNotes, () => notebook.list())
  ipcMain.handle(CHANNELS.eraseNotes, () => notebook.clear())
  ipcMain.handle(CHANNELS.openFlightsFolder, async (_, kind: string) => {
    const { folder } = kind === 'duo' ? duoJournal : journal
    const error = await shell.openPath(folder)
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
