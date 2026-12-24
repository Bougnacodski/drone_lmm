import { MODELS } from '../agents/models'
import type { LocalModel, PublicSettings, SettingsUpdate } from '../core/api'
import type { Provider } from '../core/types'
import { byId, create, errorMessage } from './dom'

export function setUpSettings(onChange: (settings: PublicSettings) => void): void {
  const dialog = byId<HTMLDialogElement>('settings')
  const model = byId<HTMLSelectElement>('model')
  const apiKey = byId<HTMLInputElement>('api-key')
  const keyStatus = byId('key-status')
  const deleteKey = byId<HTMLButtonElement>('delete-key')
  const localModel = byId<HTMLSelectElement>('local-model')
  const localStatus = byId('local-status')
  const localHelp = byId('local-help')
  const error = byId('settings-error')
  const providers = dialog.querySelectorAll<HTMLInputElement>('input[name="provider"]')

  const getProvider = (): Provider =>
    [...providers].find(({ checked }) => checked)?.value === 'claude' ? 'claude' : 'ollama'

  /** Only shows the settings of the chosen provider. */
  function showProvider(): void {
    for (const section of dialog.querySelectorAll<HTMLElement>('.provider')) {
      section.hidden = section.dataset['provider'] !== getProvider()
    }
    deleteKey.hidden = !hasApiKey || getProvider() !== 'claude'
  }

  model.append(...MODELS.map(({ id, label }) => createOption(id, label)))

  let hasApiKey = false
  let cloudModels = new Set<string>()

  function describeSelection(): void {
    if (!localModel.value) localStatus.textContent = 'Choose a model.'
    else if (cloudModels.has(localModel.value)) {
      localStatus.textContent =
        "This model runs on Ollama's servers: the whole flight is sent there. It needs an Ollama account, and its limits or prices apply."
    } else localStatus.textContent = 'Free, no key needed. Nothing leaves your computer.'
  }

  /** Ollama may be closed or slow, so this never holds up the rest of the dialog. */
  async function refreshLocalModels(selected: string | undefined): Promise<void> {
    const show = (models: LocalModel[], status: string): void => {
      localModel.replaceChildren(
        ...models.map(({ name, cloud, problem }) => {
          const remark = problem ?? (cloud ? 'cloud' : undefined)
          const option = createOption(name, remark ? `${name} (${remark})` : name)
          option.disabled = problem !== undefined
          return option
        }),
      )
      const usable = models.filter(({ problem }) => problem === undefined)
      localModel.disabled = usable.length === 0
      // Never falls back to a cloud model: sending data away has to be a choice.
      const shown =
        usable.find(({ name }) => name === selected) ?? usable.find(({ cloud }) => !cloud)
      localModel.value = shown?.name ?? ''
      cloudModels = new Set(usable.filter(({ cloud }) => cloud).map(({ name }) => name))
      localStatus.textContent = status
      if (usable.length > 0) describeSelection()
    }
    localHelp.hidden = true
    show([], 'Looking for installed models…')
    try {
      const models = await window.drone.listLocalModels()
      show(models, 'No compatible model.')
      localHelp.hidden = false
    } catch (cause) {
      show([], errorMessage(cause))
    }
  }

  async function open(): Promise<void> {
    const settings = await window.drone.getSettings()
    hasApiKey = settings.hasApiKey
    providers.forEach((radio) => (radio.checked = radio.value === settings.provider))
    showProvider()
    model.value = settings.model
    apiKey.value = ''
    error.textContent = ''
    keyStatus.textContent = settings.hasApiKey
      ? 'A key is saved. Leave empty to keep it.'
      : 'The key is encrypted with your system keychain and never shown again.'
    dialog.showModal()
    await refreshLocalModels(settings.localModel)
  }

  async function save(update: SettingsUpdate): Promise<void> {
    try {
      onChange(await window.drone.saveSettings(update))
      apiKey.value = ''
      dialog.close()
    } catch (cause) {
      error.textContent = errorMessage(cause)
    }
  }

  providers.forEach((radio) => radio.addEventListener('change', showProvider))
  localModel.addEventListener('change', describeSelection)
  byId('open-settings').addEventListener('click', () => void open())
  byId('cancel-settings').addEventListener('click', () => dialog.close())
  deleteKey.addEventListener('click', () => void save({ provider: getProvider(), model: model.value, apiKey: '' }))
  byId('settings-form').addEventListener('submit', (event) => {
    event.preventDefault()
    void save({
      provider: getProvider(),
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
