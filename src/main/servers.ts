import { readFile, writeFile } from 'node:fs/promises'
import { MODELS } from '../agents/models'
import { listModels, localOllama, type OllamaTransport } from '../agents/ollama'
import type { LlmServer, PairingRequest } from '../core/api'
import { DAEMON_PORT, daemonTransport, findDaemons, identifyDaemon } from './daemon-client'
import type { DaemonAddress, DaemonInfo } from './daemon-client'
import type { Vault } from './vault'

interface PairedServer extends DaemonInfo, DaemonAddress {
  encryptedCode: string
}

/** Every place where an LLM can run: this computer, the paired ones and the API. */
export class ServerRegistry {
  constructor(
    private readonly file: string,
    private readonly vault: Vault,
    private readonly hasApiKey: () => Promise<boolean>,
    private readonly search = findDaemons,
  ) {}

  async list(): Promise<LlmServer[]> {
    const [paired, found] = await Promise.all([this.read(), this.search()])
    const known = new Set(paired.map(({ id }) => id))
    const [local, claude, ...daemons] = await Promise.all([
      this.probe({ id: 'local', kind: 'local', name: 'This computer' }, localOllama()),
      this.describeClaude(),
      ...paired.map((server) => this.locate(server, found.find(({ id }) => id === server.id))),
    ])
    const strangers = found
      .filter(({ id }) => !known.has(id))
      .map(({ id, name, address, port }): LlmServer => {
        return { id, kind: 'daemon', name, address, port, status: 'unpaired', models: [] }
      })
    return [local, ...daemons, ...strangers, claude]
  }

  /** Checks the code with the other computer before keeping it. */
  async pair({ address, port = DAEMON_PORT, code }: PairingRequest): Promise<void> {
    const place = { address: String(address).trim(), port: Number(port) }
    if (!place.address) throw new Error('Enter the address of the other computer.')
    const secret = String(code).trim()
    if (!secret) throw new Error('Enter the pairing code.')
    const info = await identifyDaemon(daemonTransport(place, secret))
    const server = { ...info, ...place, encryptedCode: await this.vault.encrypt(secret) }
    const others = (await this.read()).filter(({ id }) => id !== info.id)
    await this.write([...others, server])
  }

  async forget(id: string): Promise<void> {
    await this.write((await this.read()).filter((server) => server.id !== id))
  }

  /** For a flight. `name` is missing for this computer. */
  async connect(id = 'local'): Promise<{ transport: OllamaTransport; name?: string }> {
    if (id === 'local') return { transport: localOllama() }
    const server = (await this.read()).find((server) => server.id === id)
    if (!server) throw new Error('This server is not paired any more. Choose another one.')
    return { transport: await this.reach(server), name: server.name }
  }

  /** The router may have given another address to the computer since the last time. */
  private async locate(
    server: PairedServer,
    found: DaemonAddress | undefined,
  ): Promise<LlmServer> {
    const { id, name, address, port } = server
    const shown = { id, kind: 'daemon', name } as const
    const places = [...(found ? [found] : []), { address, port }]
    let problem: unknown
    for (const place of places) {
      try {
        const current = { ...server, address: place.address, port: place.port }
        const transport = await this.reach(current)
        const info = await identifyDaemon(transport)
        if (info.id !== id) continue
        if (place.address !== address || place.port !== port) await this.replace(current)
        return this.probe({ ...shown, address: place.address, port: place.port }, transport)
      } catch (error) {
        problem ??= error
      }
    }
    return { ...shown, address, port, status: 'offline', problem: describe(problem), models: [] }
  }

  private async probe(
    server: Omit<LlmServer, 'status' | 'models'>,
    transport: OllamaTransport,
  ): Promise<LlmServer> {
    try {
      return { ...server, status: 'online', models: await listModels(transport) }
    } catch (error) {
      return { ...server, status: 'offline', problem: describe(error), models: [] }
    }
  }

  private async describeClaude(): Promise<LlmServer> {
    const server = { id: 'claude', kind: 'claude', name: 'Claude API' } as const
    return (await this.hasApiKey())
      ? { ...server, status: 'online', models: MODELS.map(({ id, label }) => ({ name: id, label })) }
      : { ...server, status: 'offline', problem: 'Add your API key in Settings.', models: [] }
  }

  private async reach({ encryptedCode, name, ...place }: PairedServer): Promise<OllamaTransport> {
    let code: string
    try {
      code = await this.vault.decrypt(encryptedCode)
    } catch (error) {
      throw new Error(`Cannot decrypt the pairing code of ${name}. Pair it again.`, { cause: error })
    }
    return daemonTransport(place, code, name)
  }

  private async replace(server: PairedServer): Promise<void> {
    const servers = await this.read()
    await this.write(servers.map((other) => (other.id === server.id ? server : other)))
  }

  private async read(): Promise<PairedServer[]> {
    try {
      return JSON.parse(await readFile(this.file, 'utf8')) as PairedServer[]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('Cannot read the list of servers.', { cause: error })
    }
  }

  private async write(servers: PairedServer[]): Promise<void> {
    await writeFile(this.file, JSON.stringify(servers, null, 2), { mode: 0o600 })
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : 'This server does not answer.'
