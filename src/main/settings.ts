import { safeStorage } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { DEFAULT_MODEL, isKnownModel } from '../agents/models'
import type { PublicSettings, SettingsUpdate } from '../core/api'

interface StoredSettings {
  model: string
  localModel?: string
  /** Encrypted by the operating system's key store, then base64. */
  encryptedApiKey?: string
}

export class SettingsStore {
  constructor(private readonly file: string) {}

  async getPublic(): Promise<PublicSettings> {
    const { model, localModel, encryptedApiKey } = await this.read()
    return { model, localModel, hasApiKey: encryptedApiKey !== undefined }
  }

  async save({ model, localModel, apiKey }: SettingsUpdate): Promise<PublicSettings> {
    if (!isKnownModel(model)) throw new Error('Modèle inconnu.')
    const stored = await this.read()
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
      throw new Error("Impossible de déchiffrer la clé d'API. Saisis-la de nouveau.", {
        cause: error,
      })
    }
  }

  private async read(): Promise<StoredSettings> {
    let content: string
    try {
      content = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { model: DEFAULT_MODEL }
      throw error
    }
    const stored = JSON.parse(content) as StoredSettings
    return { ...stored, model: isKnownModel(stored.model) ? stored.model : DEFAULT_MODEL }
  }
}

async function encrypt(apiKey: string): Promise<string> {
  // On Linux without a key store, Electron would only obfuscate the key.
  const obfuscatedOnly =
    process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
  if (obfuscatedOnly || !(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error("Aucun trousseau système disponible : la clé n'a pas été enregistrée.")
  }
  return (await safeStorage.encryptStringAsync(apiKey)).toString('base64')
}
