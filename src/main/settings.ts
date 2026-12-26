import { readFile, writeFile } from 'node:fs/promises'
import { DEFAULT_MODEL, isKnownModel } from '../agents/models'
import type { PublicSettings, SettingsUpdate } from '../core/api'
import type { Provider } from '../core/types'
import type { Vault } from './vault'

/** Local first: it needs no key and sends nothing away. */
const DEFAULTS: StoredSettings = { provider: 'ollama', model: DEFAULT_MODEL }

interface StoredSettings {
  provider: Provider
  model: string
  localModel?: string
  encryptedApiKey?: string
}

export class SettingsStore {
  constructor(
    private readonly file: string,
    private readonly vault: Vault,
  ) {}

  async getPublic(): Promise<PublicSettings> {
    const { provider, model, localModel, encryptedApiKey } = await this.read()
    return { provider, model, localModel, hasApiKey: encryptedApiKey !== undefined }
  }

  async save({ provider, model, localModel, apiKey }: SettingsUpdate): Promise<PublicSettings> {
    if (!isKnownModel(model)) throw new Error('Unknown model.')
    if (provider !== 'ollama' && provider !== 'claude') throw new Error('Unknown provider.')
    const stored = await this.read()
    stored.provider = provider
    stored.model = model
    if (localModel !== undefined) stored.localModel = String(localModel)
    if (apiKey !== undefined) {
      const trimmed = apiKey.trim()
      if (trimmed) stored.encryptedApiKey = await this.vault.encrypt(trimmed)
      else delete stored.encryptedApiKey
    }
    await writeFile(this.file, JSON.stringify(stored, null, 2), { mode: 0o600 })
    return this.getPublic()
  }

  /** For the main process only. Never send the result to the window. */
  async getApiKey(): Promise<string | null> {
    const { encryptedApiKey } = await this.read()
    if (!encryptedApiKey) return null
    try {
      return await this.vault.decrypt(encryptedApiKey)
    } catch (error) {
      throw new Error('Cannot decrypt the API key. Enter it again.', {
        cause: error,
      })
    }
  }

  private async read(): Promise<StoredSettings> {
    let content: string
    try {
      content = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULTS }
      throw error
    }
    const stored = JSON.parse(content) as Partial<StoredSettings>
    const settings = { ...DEFAULTS, ...stored }
    return { ...settings, model: isKnownModel(settings.model) ? settings.model : DEFAULT_MODEL }
  }
}
