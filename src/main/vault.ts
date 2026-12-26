import { safeStorage } from 'electron'

/** Secrets at rest, encrypted by the operating system's key store, then base64. */
export interface Vault {
  encrypt(secret: string): Promise<string>
  decrypt(encrypted: string): Promise<string>
}

export const systemVault: Vault = {
  async encrypt(secret) {
    // On Linux without a key store, Electron would only obfuscate the secret.
    const obfuscatedOnly =
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
    if (obfuscatedOnly || !(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('No system keychain available: nothing was saved.')
    }
    return (await safeStorage.encryptStringAsync(secret)).toString('base64')
  },
  async decrypt(encrypted) {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))
    return result
  },
}
