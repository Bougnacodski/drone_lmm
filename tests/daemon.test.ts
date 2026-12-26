import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createIdentity, startDaemon, startupScript } from '../daemon/drone-daemon.mts'
import { listModels } from '../src/agents/ollama'
import { daemonTransport, findDaemons, identifyDaemon } from '../src/main/daemon-client'
import { ServerRegistry } from '../src/main/servers'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** Ollama as the daemon sees it, then the daemon in front. */
async function startServer() {
  const calls: string[] = []
  let onAborted = (): void => {}
  const aborted = new Promise<void>((resolve) => (onAborted = resolve))
  const ollama = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    calls.push(`${request.method} ${request.url} ${body}`)
    if (request.url === '/api/tags') return response.end('{"models":[{"name":"small:4b"}]}')
    if (request.url === '/api/show') return response.end('{"capabilities":["completion","tools"]}')
    // A model that never finishes.
    response.write('{"message":{"content":"a"}}\n')
    response.on('close', onAborted)
  })
  await new Promise<void>((resolve) => ollama.listen(0, '127.0.0.1', resolve))
  const identity = createIdentity()
  const daemon = await startDaemon({
    ...identity,
    name: 'Huawei',
    port: 0,
    ollamaUrl: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`,
  })
  cleanups.push(daemon.close, () => ollama.close())
  return { ...identity, port: daemon.port, calls, aborted }
}

const signal = AbortSignal.timeout(5000)

describe('drone daemon', () => {
  it('lends its models to who knows the code, however it is typed', async () => {
    const { id, port, code } = await startServer()
    const typed = code.toLowerCase().replaceAll('-', ' ')
    const transport = daemonTransport({ address: '127.0.0.1', port }, typed)
    expect(await identifyDaemon(transport)).toEqual({ id, name: 'Huawei' })
    expect(await listModels(transport)).toEqual([{ name: 'small:4b' }])
  })

  it('refuses a wrong code before any request reaches Ollama', async () => {
    const { port, calls } = await startServer()
    const transport = daemonTransport({ address: '127.0.0.1', port }, createIdentity().code, 'Huawei')
    await expect(listModels(transport)).rejects.toThrow('Huawei refused the pairing code.')
    expect(calls).toEqual([])
  })

  it('does not let anyone install or delete a model', async () => {
    const { port, code, calls } = await startServer()
    const transport = daemonTransport({ address: '127.0.0.1', port }, code)
    for (const path of ['/api/pull', '/api/delete', '/api/tags/../pull']) {
      expect((await transport(path, { body: '{}', signal })).status).toBe(404)
    }
    expect(calls).toEqual([])
  })

  it('streams, and stops the model when the app gives up', async () => {
    const { port, code, aborted } = await startServer()
    const stop = new AbortController()
    const transport = daemonTransport({ address: '127.0.0.1', port }, code)
    const response = await transport('/api/chat', { body: '{}', signal: stop.signal })
    const first = await response.body!.getReader().read()
    expect(new TextDecoder().decode(first.value)).toContain('"a"')
    stop.abort()
    await aborted
  })

  it('answers the search of the app without giving its code', async () => {
    const { id, port } = await startServer()
    expect(await findDaemons(['127.0.0.1'], port)).toEqual([
      { id, name: 'Huawei', address: '127.0.0.1', port },
    ])
  })

  it('writes a Windows start-up script with the path in quotes', () => {
    const { file, content } = startupScript('C:\\Users\\x\\AppData', 'C:\\My files\\drone-daemon.mts')
    expect(file).toContain('Startup')
    expect(content).toContain('node "C:\\My files\\drone-daemon.mts"')
  })
})

describe('ServerRegistry', () => {
  it('pairs, follows a new address, then forgets', async () => {
    const { id, port, code } = await startServer()
    const folder = mkdtempSync(join(tmpdir(), 'servers-'))
    cleanups.push(() => rmSync(folder, { recursive: true }))
    const file = join(folder, 'servers.json')
    const vault = {
      encrypt: async (text: string) => Buffer.from(text).toString('base64'),
      decrypt: async (text: string) => Buffer.from(text, 'base64').toString(),
    }
    let found = [{ id, name: 'Huawei', address: '127.0.0.1', port }]
    const registry = new ServerRegistry(file, vault, async () => false, async () => found)
    const get = async () => (await registry.list()).find((server) => server.id === id)

    expect(await get()).toMatchObject({ status: 'unpaired', models: [] })
    const place = { address: '127.0.0.1', port }
    await expect(registry.pair({ ...place, code: 'WRONG' })).rejects.toThrow('refused')
    await registry.pair({ ...place, code })
    expect(await get()).toMatchObject({ status: 'online', models: [{ name: 'small:4b' }] })
    expect(readFileSync(file, 'utf8')).not.toContain(code)
    expect(await registry.connect(id)).toMatchObject({ name: 'Huawei' })

    // Saved with a port that no longer answers: the search tells the new one.
    writeFileSync(file, readFileSync(file, 'utf8').replace(String(port), '1'))
    expect(await get()).toMatchObject({ status: 'online', port })
    expect(readFileSync(file, 'utf8')).toContain(String(port))

    found = []
    await registry.forget(id)
    expect(await get()).toBeUndefined()
    await expect(registry.connect(id)).rejects.toThrow('not paired any more')
  })
})
