import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { request as httpsRequest, type RequestOptions } from 'node:https'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'
import type { OllamaTransport } from '../agents/ollama'

// The daemon has the same values in daemon/drone-daemon.mts, which must stay a single file.
export const DAEMON_PORT = 47800
const SERVICE = 'drone-daemon'
const IDENTITY = 'drone-llm'
const CIPHERS = 'ECDHE-PSK-CHACHA20-POLY1305'

const CONNECT_TIMEOUT_MS = 5_000
const SEARCH_MS = 700
const MAX_NAME_LENGTH = 60

export interface DaemonAddress {
  address: string
  port: number
}

export interface DaemonInfo {
  id: string
  name: string
}

/** Typed by hand from the screen of the other computer. */
const toKey = (code: string): Buffer =>
  createHash('sha256').update(code.toUpperCase().replace(/[^0-9A-Z]/g, '')).digest()

/**
 * Reaches the Ollama of another computer through its daemon. The pairing code is
 * the key of the connection: a wrong one, or an impostor, fails before any data
 * is sent.
 */
export function daemonTransport(
  { address, port }: DaemonAddress,
  code: string,
  name = address,
): OllamaTransport {
  const psk = toKey(code)
  return (path, { body, signal }) =>
    new Promise((resolve, reject) => {
      const options: RequestOptions & { pskCallback: () => { psk: Buffer; identity: string } } = {
        host: address,
        port,
        path,
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'content-length': Buffer.byteLength(body) },
        signal,
        // One connection per request: a shared one would skip the check of the code.
        agent: false,
        ciphers: CIPHERS,
        maxVersion: 'TLSv1.2',
        pskCallback: () => ({ psk, identity: IDENTITY }),
        // There is no certificate. Knowing the code is what proves who answers.
        checkServerIdentity: () => undefined,
      }
      const request = httpsRequest(options, (message) => {
        const stream = Readable.toWeb(message) as ReadableStream<Uint8Array>
        resolve(new Response(stream, { status: message.statusCode ?? 502 }))
      })
      request.on('socket', (socket) => {
        // Only until it is connected: a model may then think for minutes.
        const timer = setTimeout(
          () => request.destroy(new Error('No answer.')),
          CONNECT_TIMEOUT_MS,
        )
        socket.once('secureConnect', () => clearTimeout(timer))
        socket.once('close', () => clearTimeout(timer))
        socket.setKeepAlive(true, 10_000)
      })
      request.on('error', (error: NodeJS.ErrnoException) => {
        if (signal.aborted) return reject(error)
        const reason =
          error.code === 'EPROTO'
            ? `${name} refused the pairing code.`
            : `${name} is not responding. Check that it is awake and that its daemon is running.`
        reject(new Error(reason, { cause: error }))
      })
      request.end(body)
    })
}

/** Asks a daemon who it is. Fails when the code is wrong. */
export async function identifyDaemon(transport: OllamaTransport): Promise<DaemonInfo> {
  const response = await transport('/info', { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  const info = (await response.json()) as { service?: unknown; id?: unknown; name?: unknown }
  if (info.service !== SERVICE || typeof info.id !== 'string') {
    throw new Error('This computer does not run the drone daemon.')
  }
  return { id: info.id, name: cleanName(info.name) }
}

/**
 * Asks the local network which computers run the daemon. Anyone there can answer,
 * so a name found this way proves nothing until the computers are paired.
 */
export function findDaemons(
  targets = broadcastAddresses(),
  port = DAEMON_PORT,
): Promise<(DaemonInfo & DaemonAddress)[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DaemonInfo & DaemonAddress>()
    const socket = createSocket('udp4')
    const finish = (): void => {
      socket.close()
      resolve([...found.values()])
    }
    socket.on('message', (message, { address }) => {
      try {
        const answer = JSON.parse(message.toString()) as Record<string, unknown>
        const { service, id, name } = answer
        const port = Number(answer['port'])
        if (service !== SERVICE || typeof id !== 'string') return
        if (Number.isInteger(port) && port > 0 && port < 65536) {
          found.set(id, { id, name: cleanName(name), address, port })
        }
      } catch {
        // Not a daemon.
      }
    })
    socket.on('error', () => {
      // Without a network there is nothing to find.
    })
    socket.bind(0, () => {
      socket.setBroadcast(true)
      for (const target of targets) socket.send(`${SERVICE}?`, port, target, () => {})
    })
    setTimeout(finish, SEARCH_MS)
  })
}

const cleanName = (name: unknown): string =>
  String(name ?? '').slice(0, MAX_NAME_LENGTH) || 'Unnamed computer'

/** The last address of each network that this computer is on. */
function broadcastAddresses(): string[] {
  const addresses = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address, netmask }) => {
      const mask = netmask.split('.').map(Number)
      return address
        .split('.')
        .map((part, index) => Number(part) | (~mask[index]! & 255))
        .join('.')
    })
  return [...new Set(addresses)]
}
