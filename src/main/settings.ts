import { safeStorage } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { DEFAULT_MODEL, isKnownModel } from '../agents/models'
import type { PublicSettings, SettingsUpdate } from '../core/api'
import type { Provider } from '../core/types'

/** Local first: it needs no key and sends nothing away. */
const DEFAULTS: StoredSettings = { provider: 'ollama', model: DEFAULT_MODEL }

interface StoredSettings {
  provider: Provider
  model: string
  localModel?: string
  /** Encrypted by the operating system's key store, then base64. */
  encryptedApiKey?: string
}

export class SettingsStore {
  constructor(private readonly file: string) {}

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
      if (trimmed) stored.encryptedApiKey = await encrypt(trimmed)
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
      const { result } = await safeStorage.decryptStringAsync(
        Buffer.from(encryptedApiKey, 'base64'),
      )
      return result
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

async function encrypt(apiKey: string): Promise<string> {
  // On Linux without a key store, Electron would only obfuscate the key.
  const obfuscatedOnly =
    process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
  if (obfuscatedOnly || !(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('No system keychain available: the key was not saved.')
  }
  return (await safeStorage.encryptStringAsync(apiKey)).toString('base64')
}
