/**
 * Lends the Ollama of this computer to the Drone LLM app of another one.
 *
 *     node drone-daemon.mts
 *
 * It is a single file with no dependency, so that it can be copied anywhere with
 * Node.js 22.18 or later. Ollama has no password: it stays reachable from this
 * computer only, and the daemon is the door. The pairing code is the key of an
 * encrypted connection (TLS with a pre-shared key), and never travels.
 */
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// The app has the same values in src/main/daemon-client.ts.
const PORT = 47800
const SERVICE = 'drone-daemon'
const IDENTITY = 'drone-llm'
const CIPHERS = 'ECDHE-PSK-CHACHA20-POLY1305'

/** Only what a flight needs: nobody can install or delete a model from the network. */
const ROUTES = new Set(['GET /api/tags', 'POST /api/show', 'POST /api/chat'])
const MAX_BODY_BYTES = 10_000_000

/** Without the letters that look like digits. 16 of them make 80 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export interface DaemonIdentity {
  id: string
  /** What the operator types in the app, once. */
  code: string
}

export interface DaemonOptions extends DaemonIdentity {
  name: string
  port: number
  ollamaUrl: string
}

export function createIdentity(): DaemonIdentity {
  const letters = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
  return { id: randomUUID(), code: letters.match(/.{4}/g)!.join('-') }
}

const toKey = (code: string): Buffer =>
  createHash('sha256').update(code.toUpperCase().replace(/[^0-9A-Z]/g, '')).digest()

export async function startDaemon(options: DaemonOptions): Promise<{
  port: number
  close: () => void
}> {
  const { id, name, ollamaUrl } = options
  const key = toKey(options.code)

  const server = createServer(
    {
      ciphers: CIPHERS,
      // Node.js only supports pre-shared keys up to this version.
      maxVersion: 'TLSv1.2',
      pskCallback: (_socket: unknown, identity: string) => (identity === IDENTITY ? key : null),
    },
    (request, response) => {
      if (request.method === 'GET' && request.url === '/info') {
        response.end(JSON.stringify({ service: SERVICE, id, name }))
      } else if (ROUTES.has(`${request.method} ${request.url}`)) {
        forward(request, response, ollamaUrl)
      } else {
        fail(response, 404, 'The daemon does not offer this.')
      }
    },
  )
  // Someone without the pairing code. The connection is already closed.
  server.on('tlsClientError', () => {})
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, '0.0.0.0', resolve)
  })
  const { port } = server.address() as AddressInfo

  // Answers the app when it looks for servers. It gives a name, never the code.
  const beacon = createSocket({ type: 'udp4', reuseAddr: true })
  beacon.on('message', (message, sender) => {
    if (message.toString() !== `${SERVICE}?`) return
    beacon.send(JSON.stringify({ service: SERVICE, id, name, port }), sender.port, sender.address)
  })
  beacon.on('error', (error) => console.error(`The app cannot find this computer by itself: ${error.message}`))
  beacon.bind(port)

  return {
    port,
    close: () => {
      beacon.close()
      server.close()
      server.closeAllConnections()
    },
  }
}

/** Streams both ways. Nothing is kept or logged. */
function forward(request: IncomingMessage, response: ServerResponse, ollamaUrl: string): void {
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
    fail(response, 413, 'The request is too large.')
    return
  }
  // No time limit: a small computer can take minutes to read a long flight.
  const upstream = httpRequest(
    ollamaUrl + request.url,
    { method: request.method, headers: { 'content-type': 'application/json' } },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, { 'content-type': 'application/json' })
      answer.on('error', () => response.destroy())
      answer.pipe(response)
    },
  )
  upstream.on('error', () => {
    if (response.headersSent) response.destroy()
    else fail(response, 502, 'Ollama is not running on this computer.')
  })
  // The operator pressed Emergency stop: the model must stop thinking too.
  response.on('close', () => upstream.destroy())
  request.pipe(upstream)
}

function fail(response: ServerResponse, status: number, error: string): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error }))
}

function loadIdentity(file: string, renew: boolean): DaemonIdentity {
  let known: DaemonIdentity | undefined
  try {
    known = JSON.parse(readFileSync(file, 'utf8')) as DaemonIdentity
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (known && !renew) return known
  const identity = { ...createIdentity(), ...(known && { id: known.id }) }
  writeFileSync(file, JSON.stringify(identity, null, 2), { mode: 0o600 })
  return identity
}

/** The scripts of this folder run when the user signs in to Windows. */
export function startupScript(appData: string, daemon: string): { file: string; content: string } {
  return {
    file: join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'drone-daemon.cmd'),
    content: ['@echo off', 'chcp 65001 >nul', `start "Drone daemon" /min node "${daemon}"`, ''].join('\r\n'),
  }
}

function setStartup(enabled: boolean): void {
  const appData = process.env['APPDATA']
  if (process.platform !== 'win32' || !appData) {
    throw new Error('--install and --uninstall only work on Windows.')
  }
  const { file, content } = startupScript(appData, fileURLToPath(import.meta.url))
  if (enabled) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
    console.log('The daemon will start when you sign in to Windows.')
  } else {
    rmSync(file, { force: true })
    console.log('The daemon will no longer start by itself.')
  }
}

const HELP = `Usage: node drone-daemon.mts [options]

  --name <name>    Name shown in the app (default: the name of this computer)
  --port <port>    Port to listen on (default: ${PORT})
  --ollama <url>   Address of Ollama (default: http://127.0.0.1:11434)
  --new-code       Replace the pairing code, which disconnects the paired apps
  --install        Windows: also start when you sign in
  --uninstall      Windows: stop doing so`

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      name: { type: 'string', default: hostname() },
      port: { type: 'string', default: String(PORT) },
      ollama: { type: 'string', default: 'http://127.0.0.1:11434' },
      'new-code': { type: 'boolean', default: false },
      install: { type: 'boolean', default: false },
      uninstall: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) return console.log(HELP)
  if (values.uninstall) return setStartup(false)
  if (values.install) setStartup(true)

  const identity = loadIdentity(join(homedir(), '.drone-daemon.json'), values['new-code'])
  const { port } = await startDaemon({
    ...identity,
    name: values.name,
    port: Number(values.port),
    ollamaUrl: values.ollama.replace(/\/$/, ''),
  })
  console.log(`Drone daemon "${values.name}" is ready on port ${port}.`)
  console.log(`Pairing code: ${identity.code}`)
  console.log('In the app, open Central, find this computer under Servers and press Pair.')
  console.log('Keep this window open. Press Ctrl+C to stop.')
}

// Not when a test imports this file.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const { code, message } = error as NodeJS.ErrnoException
    console.error(code === 'EADDRINUSE' ? 'The daemon is already running on this computer.' : message)
    process.exitCode = 1
  })
}
