import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { listLocalModels, OllamaAgent } from '../src/agents/ollama'
import { createFlight, SMALL_MAP } from './helpers'

interface ChatRequest {
  messages: { role: string; content: string }[]
  think?: boolean
  options: { num_ctx: number }
}

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((server) => server.close()))

/** A stand-in for Ollama that answers with the format of its documentation. */
async function startOllama(replies: object[][], capabilities = ['completion', 'tools']) {
  const requests: ChatRequest[] = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = text ? JSON.parse(text) : {}
    switch (request.url) {
      case '/api/tags':
        response.end(
          JSON.stringify({
            models: [
              { name: 'good:8b' },
              { name: 'no-tools:1b' },
              { name: 'big:cloud', remote_host: 'https://ollama.com' },
            ],
          }),
        )
        return
      case '/api/show':
        response.end(
          JSON.stringify({ capabilities: body.model === 'no-tools:1b' ? [] : capabilities }),
        )
        return
      default: {
        requests.push(body)
        const lines = (replies.shift() ?? []).map((chunk) => `${JSON.stringify(chunk)}\n`).join('')
        // Cut in the middle of a line, as a network would.
        response.write(lines.slice(0, 25))
        setTimeout(() => response.end(lines.slice(25)), 5)
      }
    }
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { baseUrl, requests }
}

const done = (extra: object = {}) => ({
  message: { content: '' },
  done: true,
  done_reason: 'stop',
  prompt_eval_count: 100,
  eval_count: 10,
  ...extra,
})
const call = (name: string, args: object = {}) => ({
  message: { content: '', tool_calls: [{ function: { name, arguments: args } }] },
  done: false,
})

function fly(baseUrl: string) {
  return createFlight(
    new OllamaAgent({ baseUrl, model: 'good:8b', mission: 'M1', map: SMALL_MAP }),
  )
}

describe('OllamaAgent', () => {
  it('flies a mission from streamed tool calls', async () => {
    const { baseUrl, requests } = await startOllama(
      [
        [
          { message: { thinking: 'I ' } },
          { message: { thinking: 'think' } },
          call('take_off', { explanation: 'go' }),
          done(),
        ],
        [{ message: { content: 'I am done.' } }, call('finish', { report: 'ok' }), done()],
      ],
      ['tools', 'thinking'],
    )
    const { flight, turns } = fly(baseUrl)

    expect(await flight.run()).toMatchObject({
      outcome: 'finished',
      report: 'ok',
      usage: { inputTokens: 200, outputTokens: 20 },
    })
    expect(turns().map((turn) => turn.decision)).toEqual([
      { name: 'take_off', input: {}, explanation: 'go', reasoning: 'I think' },
      { name: 'finish', input: { report: 'ok' }, explanation: 'I am done.' },
    ])
    expect(requests[0]!.think).toBe(true)
    expect(requests[0]!.options.num_ctx).toBeGreaterThan(4096)
    expect(requests[1]!.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ])
    expect(requests[1]!.messages.at(-1)).toMatchObject({ tool_name: 'take_off' })
    expect(requests[1]!.messages[2]).not.toHaveProperty('thinking')
  })

  it('does not ask a model to think when it cannot', async () => {
    const { baseUrl, requests } = await startOllama([[call('finish', { report: '' }), done()]])
    await fly(baseUrl).flight.run()
    expect(requests[0]).not.toHaveProperty('think')
  })

  it('discards cut answers, reminds the model, then gives up', async () => {
    const text = [{ message: { content: 'Hello' } }, done()]
    const cut = [call('move', {}), done({ done_reason: 'length' })]
    const { baseUrl, requests } = await startOllama([cut, text, text])
    expect(await fly(baseUrl).flight.run()).toMatchObject({ outcome: 'agent_stopped', turns: 0 })
    expect(requests).toHaveLength(3)
    expect(requests[1]!.messages).toEqual(requests[0]!.messages)
    expect(requests[2]!.messages.at(-1)!.content).toContain('Choose a command')
  })

  it('stops before Ollama would drop the start of the flight', async () => {
    const { baseUrl, requests } = await startOllama([
      [call('take_off'), done({ prompt_eval_count: 21_000 })],
    ])
    expect(await fly(baseUrl).flight.run()).toMatchObject({
      outcome: 'agent_stopped',
      detail: expect.stringContaining('context is full'),
      turns: 1,
    })
    expect(requests).toHaveLength(1)
  })

  it('reports an error sent in the middle of the stream', async () => {
    const { baseUrl } = await startOllama([[{ error: 'out of memory' }]])
    expect(await fly(baseUrl).flight.run()).toMatchObject({
      outcome: 'error',
      detail: 'Ollama error: out of memory',
    })
  })
})

describe('listLocalModels', () => {
  it('keeps the models that support tools and run on this computer', async () => {
    const { baseUrl } = await startOllama([])
    expect(await listLocalModels(baseUrl)).toEqual(['good:8b'])
  })

  it('says so when Ollama is not running', async () => {
    await expect(listLocalModels('http://127.0.0.1:1')).rejects.toThrow('Ollama is not responding')
  })
})
