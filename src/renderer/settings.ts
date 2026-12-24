import { MODELS } from '../agents/models'
import type { SettingsUpdate } from '../core/api'
import { byId, create, errorMessage } from './dom'

export function setUpSettings(): void {
  const dialog = byId<HTMLDialogElement>('settings')
  const model = byId<HTMLSelectElement>('model')
  const apiKey = byId<HTMLInputElement>('api-key')
  const keyStatus = byId('key-status')
  const deleteKey = byId<HTMLButtonElement>('delete-key')
  const localModel = byId<HTMLSelectElement>('local-model')
  const localStatus = byId('local-status')
  const error = byId('settings-error')

  model.append(...MODELS.map(({ id, label }) => createOption(id, label)))

  /** Ollama may be closed or slow, so this never holds up the rest of the dialog. */
  async function refreshLocalModels(selected: string | undefined): Promise<void> {
    const show = (names: string[], status: string): void => {
      localModel.replaceChildren(...names.map((name) => createOption(name, name)))
      localModel.disabled = names.length === 0
      if (selected && names.includes(selected)) localModel.value = selected
      localStatus.textContent = status
    }
    show([], 'Recherche des modèles installés…')
    try {
      const names = await window.drone.listLocalModels()
      const status = names.length
        ? 'Gratuit et sans clé. Rien ne quitte ton ordinateur.'
        : 'Aucun modèle compatible. Installes-en un, par exemple : ollama pull qwen3.5:9b'
      show(names, status)
    } catch (cause) {
      show([], errorMessage(cause))
    }
  }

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
    await refreshLocalModels(settings.localModel)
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
    void save({
      model: model.value,
      localModel: localModel.value || undefined,
      apiKey: apiKey.value.trim() || undefined,
    })
  })
}

function createOption(value: string, label: string): HTMLOptionElement {
  const option = create('option', '', label)
  option.value = value
  return option
}
