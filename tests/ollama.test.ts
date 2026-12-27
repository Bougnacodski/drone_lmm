import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { LlmPilot, pilotBrief } from '../src/agents/agent'
import { listModels, localOllama, OllamaConversation } from '../src/agents/ollama'
import { createFlight, SMALL_MAP } from './helpers'

interface ChatRequest {
  messages: { role: string; content: string }[]
  think?: boolean
  tools?: object[]
  format?: object
  options: { num_ctx?: number }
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
              { name: 'embed:1b' },
              { name: 'broken:1b' },
              { name: 'big:cloud', remote_host: 'https://ollama.com' },
            ],
          }),
        )
        return
      case '/api/show':
        if (body.model === 'broken:1b') response.statusCode = 500
        response.end(
          JSON.stringify({
            ...(body.model.endsWith('cloud') && { remote_host: 'https://ollama.com' }),
            capabilities: body.model === 'embed:1b' ? ['embedding'] : capabilities,
          }),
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

function fly(baseUrl: string, model = 'good:8b', thinking?: boolean) {
  return createFlight(
    new LlmPilot(
      new OllamaConversation({
        transport: localOllama(baseUrl),
        model,
        thinking,
        ...pilotBrief(SMALL_MAP, 'M1'),
      }),
    ),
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

  it('flies with a model without tools, through JSON answers', async () => {
    const answer = (tool: string, input: object = {}) =>
      JSON.stringify({ explanation: `why ${tool}`, call: { tool, input } })
    const { baseUrl, requests } = await startOllama(
      [
        [{ message: { content: `<think>{hm}</think>${answer('take_off')}` } }, done()],
        [{ message: { content: 'I will move.' } }, done()],
        [{ message: { content: answer('finish', { report: 'ok' }) } }, done()],
      ],
      ['completion'],
    )
    const { flight, turns } = fly(baseUrl)

    expect(await flight.run()).toMatchObject({ outcome: 'finished', report: 'ok' })
    expect(turns().map((turn) => turn.decision)).toEqual([
      { name: 'take_off', input: {}, explanation: 'why take_off' },
      { name: 'finish', input: { report: 'ok' }, explanation: 'why finish' },
    ])
    expect(requests[0]).not.toHaveProperty('tools')
    expect(JSON.stringify(requests[0]!.format)).toContain('take_photo')
    expect(requests[0]!.messages[0]!.content).toContain('- take_photo:')
    expect(requests[2]!.messages.map(({ role }) => role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ])
    expect(requests[2]!.messages[3]!.content).toMatch(/^Take-off complete/)
  })

  it('flies with a cloud model, with its own context and its reasoning', async () => {
    const { baseUrl, requests } = await startOllama(
      [
        [
          { message: { thinking: 'hm' } },
          { message: { tool_calls: [{ id: 'c1', function: { name: 'look', arguments: {} } }] } },
          done({ prompt_eval_count: 60_000 }),
        ],
        [call('finish', { report: 'ok' }), done()],
      ],
      ['completion', 'tools', 'thinking'],
    )
    expect(await fly(baseUrl, 'big:cloud').flight.run()).toMatchObject({ outcome: 'finished' })
    expect(requests[0]!.options).not.toHaveProperty('num_ctx')
    expect(requests[1]!.messages[2]).toMatchObject({ role: 'assistant', thinking: 'hm' })
    expect(requests[1]!.messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'c1' })
  })

  it('does not send an answer schema to a cloud model', async () => {
    const { baseUrl, requests } = await startOllama([[done()]], ['completion'])
    await fly(baseUrl, 'big:cloud').flight.run()
    expect(requests[0]).not.toHaveProperty('format')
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

  it('asks again when Ollama cannot read the call, counts it, then gives up', async () => {
    const malformed = [{ error: 'XML syntax error on line 6: element <function> closed by </parameter>' }]
    const { baseUrl, requests } = await startOllama([
      malformed,
      [call('take_off'), done()],
      malformed,
      malformed,
      malformed,
    ])
    expect(await fly(baseUrl).flight.run()).toMatchObject({
      outcome: 'agent_stopped',
      turns: 1,
      usage: { rejectedAnswers: 4 },
    })
    expect(requests[1]!.messages).toEqual(requests[0]!.messages)
    expect(requests).toHaveLength(5)
  })

  it('records the text next to a command, without sending it back to a local model', async () => {
    const replies = () => [
      [{ message: { content: 'Let me think.' } }, call('take_off', { explanation: 'go' }), done()],
      [call('finish', { report: '' }), done()],
    ]
    const local = await startOllama(replies())
    const { flight, turns } = fly(local.baseUrl)
    await flight.run()
    expect(turns()[0]!.decision).toMatchObject({ explanation: 'go', reasoning: 'Let me think.' })
    expect(local.requests[1]!.messages[2]).toMatchObject({ role: 'assistant', content: '' })
    expect(local.requests[1]!.messages[2]).toHaveProperty('tool_calls')

    const cloud = await startOllama(replies())
    await fly(cloud.baseUrl, 'big:cloud').flight.run()
    expect(cloud.requests[1]!.messages[2]).toMatchObject({ content: 'Let me think.' })
  })

  it('can fly without reasoning', async () => {
    const { baseUrl, requests } = await startOllama([[call('finish', { report: '' }), done()]], ['tools', 'thinking'])
    await fly(baseUrl, undefined, false).flight.run()
    expect(requests[0]!.think).toBe(false)
  })

  it('reports an error sent in the middle of the stream', async () => {
    const { baseUrl } = await startOllama([[{ error: 'out of memory' }]])
    expect(await fly(baseUrl).flight.run()).toMatchObject({
      outcome: 'error',
      detail: 'Ollama error: out of memory',
    })
  })
})

describe('listModels', () => {
  it('lists every model, with the reason when one cannot fly', async () => {
    const { baseUrl } = await startOllama([])
    expect(await listModels(localOllama(baseUrl))).toEqual([
      { name: 'good:8b' },
      { name: 'embed:1b', problem: 'does not write text' },
      { name: 'broken:1b' },
      { name: 'big:cloud', cloud: true },
    ])
  })

  it('says so when Ollama is not running', async () => {
    await expect(listModels(localOllama('http://127.0.0.1:1'))).rejects.toThrow('Ollama is not responding')
  })
})
