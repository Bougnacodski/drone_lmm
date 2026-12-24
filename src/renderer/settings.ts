import { MODELS } from '../agents/models'
import type { SettingsUpdate } from '../core/api'
import { byId, create, errorMessage } from './dom'

export function setUpSettings(): void {
  const dialog = byId<HTMLDialogElement>('settings')
  const model = byId<HTMLSelectElement>('model')
  const apiKey = byId<HTMLInputElement>('api-key')
  const keyStatus = byId('key-status')
  const deleteKey = byId<HTMLButtonElement>('delete-key')
  const error = byId('settings-error')

  model.append(
    ...MODELS.map(({ id, label }) => {
      const option = create('option', '', label)
      option.value = id
      return option
    }),
  )

  async function open(): Promise<void> {
    const settings = await window.drone.getSettings()
    model.value = settings.model
    apiKey.value = ''
    error.textContent = ''
    deleteKey.hidden = !settings.hasApiKey
    keyStatus.textContent = settings.hasApiKey
      ? 'Une clé est enregistrée. Laisse vide pour la garder.'
      : 'La clé est chiffrée avec le trousseau de ton ordinateur et n’est jamais réaffichée.'
    dialog.showModal()
  }

  async function save(update: SettingsUpdate): Promise<void> {
    try {
      await window.drone.saveSettings(update)
      apiKey.value = ''
      dialog.close()
    } catch (cause) {
      error.textContent = errorMessage(cause)
    }
  }

  byId('open-settings').addEventListener('click', () => void open())
  byId('cancel-settings').addEventListener('click', () => dialog.close())
  deleteKey.addEventListener('click', () => void save({ model: model.value, apiKey: '' }))
  byId('settings-form').addEventListener('submit', (event) => {
    event.preventDefault()
    void save({ model: model.value, apiKey: apiKey.value.trim() || undefined })
  })
}
