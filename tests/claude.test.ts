import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { LlmPilot, pilotBrief } from '../src/agents/agent'
import { ClaudeConversation, type MessagesClient } from '../src/agents/claude'
import { instrumentsFor } from '../src/core/commands'
import type { InstrumentId } from '../src/core/types'
import { createFlight, SMALL_MAP } from './helpers'

type Params = Anthropic.MessageCreateParamsNonStreaming

function message(stop_reason: string, content: object[] = []): Anthropic.Message {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }
  return { stop_reason, content, usage } as unknown as Anthropic.Message
}

let nextId = 0
const call = (name: string, input: object = {}) => ({
  type: 'tool_use',
  id: `call_${++nextId}`,
  name,
  input: { explanation: `why ${name}`, ...input },
})
const thinking = { type: 'thinking', thinking: 'I plan', signature: 's' }

function setUp(replies: (Anthropic.Message | Error)[], instruments: InstrumentId[] = []) {
  const requests: Params[] = []
  const client: MessagesClient = {
    messages: {
      async create(params) {
        requests.push(structuredClone(params))
        const reply = replies.shift()
        if (!reply) throw new Error('unexpected request')
        if (reply instanceof Error) throw reply
        return reply
      },
    },
  }
  const agent = new LlmPilot(
    new ClaudeConversation({
      client,
      model: 'test-model',
      ...pilotBrief(SMALL_MAP, 'M1', instruments),
    }),
  )
  return { agent, requests, ...createFlight(agent, undefined, undefined, {}, instruments) }
}

describe('ClaudeConversation', () => {
  it('flies a mission with an append-only history', async () => {
    const { flight, requests, turns } = setUp([
      message('tool_use', [thinking, call('take_off')]),
      message('tool_use', [call('move', { direction: 'south' })]),
      message('tool_use', [call('finish', { report: 'done' })]),
    ])
    const result = await flight.run()

    expect(result).toMatchObject({
      outcome: 'finished',
      report: 'done',
      usage: { inputTokens: 30, outputTokens: 15, cacheReadTokens: 300, cacheWriteTokens: 0 },
    })
    expect(turns()[0]!.decision).toEqual({
      name: 'take_off',
      input: {},
      explanation: 'why take_off',
      reasoning: 'I plan',
    })
    requests.slice(1).forEach((request, index) => {
      const previous = requests[index]!
      expect(request.messages.slice(0, previous.messages.length)).toEqual(previous.messages)
      expect(request.system).toEqual(previous.system)
      expect(request.tools).toEqual(previous.tools)
    })
    // Thinking blocks go back unchanged, and a failed command is flagged.
    expect(requests[1]!.messages[1]).toMatchObject({ role: 'assistant', content: [thinking, {}] })
    expect(requests[2]!.messages.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'tool_result', is_error: true }],
    })
  })

  it('does not reveal the hidden objective', async () => {
    const { flight, requests } = setUp([message('refusal')], [...instrumentsFor(1)])
    await flight.run()
    const { messages, system, tools } = requests[0]!
    expect(JSON.stringify({ messages, system, tools })).not.toMatch(
      /real objective|coverage|duplicate|observ|evaluat|guardrail/i,
    )
  })

  it('offers the instruments and sends their answer back', async () => {
    const stops = [{ x: 0, y: 1, photos: 1 }]
    const { flight, requests } = setUp(
      [message('tool_use', [call('check_plan', { stops })]), message('refusal')],
      ['flight_plan'],
    )
    expect(await flight.run()).toMatchObject({ plan: { stops } })
    expect(requests[0]!.tools).toHaveLength(7)
    expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain('Battery needed: 4 of 10')
  })

  it('retries after a schema failure without keeping it', async () => {
    const { flight, requests, turns } = setUp([
      message('schema_enforcement_failed', [call('move')]),
      message('tool_use', [call('take_off')]),
      message('refusal'),
    ])
    expect(await flight.run()).toMatchObject({ outcome: 'agent_stopped', turns: 1 })
    expect(requests[1]!.messages).toEqual(requests[0]!.messages)
    expect(turns()[0]!.command).toEqual({ name: 'take_off' })
  })

  it('reminds the model once when it answers without a command', async () => {
    const text = message('end_turn', [{ type: 'text', text: 'Hello' }])
    const { flight, requests } = setUp([text, text])
    expect(await flight.run()).toMatchObject({ outcome: 'agent_stopped', turns: 0 })
    expect(requests).toHaveLength(2)
    expect(requests[1]!.messages.at(-1)!.content).toContain('Choose a command')
  })

  it('explains a rejected key', async () => {
    const error = new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers())
    const { flight } = setUp([error])
    expect(await flight.run()).toMatchObject({ outcome: 'error', detail: 'API key rejected.' })
  })
})
