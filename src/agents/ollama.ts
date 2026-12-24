import { commandSpecs } from '../core/commands'
import { formatObservation, systemPrompt } from '../core/mission'
import type { InstrumentId, Observation, Usage, WorldMap } from '../core/types'
import type { Agent, AgentAnswer } from './agent'

const OLLAMA_URL = 'http://127.0.0.1:11434'

/**
 * Ollama's default can be as low as 4,096 tokens, and it silently drops the
 * oldest messages past that. A flight would then go on without part of its
 * history, so a larger window is requested and the flight stops when it is full.
 */
const CONTEXT_TOKENS = 24_576
/** Small models can think in circles. This much room is also kept free in the context. */
const MAX_OUTPUT_TOKENS = 4_096
/** Answers per turn before giving up on getting a command. */
const MAX_ATTEMPTS = 3
const LIST_TIMEOUT_MS = 5_000

interface ToolCall {
  function: { name: string; arguments: unknown }
}

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_name: string; content: string }

interface ChatChunk {
  message?: { content?: string; thinking?: string; tool_calls?: ToolCall[] }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

interface ChatReply {
  /**
   * The reasoning is not part of it. Sending it back every turn would fill the
   * context long before the battery is empty; the explanations stay.
   */
  message: ChatMessage & { role: 'assistant' }
  thinking: string
  doneReason: string | undefined
}

const createTools = (instruments: readonly InstrumentId[]) =>
  commandSpecs(instruments).map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: {
        type: 'object',
        properties: {
          explanation: { type: 'string', description: 'Why you choose this command.' },
          ...spec.parameters,
        },
        required: ['explanation', ...Object.keys(spec.parameters)],
      },
    },
  }))

/**
 * The installed models that can pilot the drone: they support tools and run on
 * this computer. Ollama also lists cloud models, which would send data away.
 */
export async function listLocalModels(baseUrl = OLLAMA_URL): Promise<string[]> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const response = await call(`${baseUrl}/api/tags`, { signal })
  const { models = [] } = (await response.json()) as {
    models?: { name: string; remote_host?: string }[]
  }
  const usable = await Promise.all(
    models
      .filter((model) => !model.remote_host)
      .map(async ({ name }) => {
        const capabilities = await getCapabilities(baseUrl, name, signal)
        return capabilities.includes('tools') ? [name] : []
      }),
  )
  return usable.flat()
}

async function getCapabilities(
  baseUrl: string,
  model: string,
  signal: AbortSignal,
): Promise<string[]> {
  const response = await call(`${baseUrl}/api/show`, {
    method: 'POST',
    body: JSON.stringify({ model }),
    signal,
  })
  return ((await response.json()) as { capabilities?: string[] }).capabilities ?? []
}

export interface OllamaAgentOptions {
  model: string
  mission: string
  map: WorldMap
  instruments?: InstrumentId[]
  baseUrl?: string
}

/** Pilots the drone with a model that runs on this computer, one tool call per turn. */
export class OllamaAgent implements Agent {
  private readonly messages: ChatMessage[]
  private readonly baseUrl: string
  private readonly tools: ReturnType<typeof createTools>
  private pendingCalls: ToolCall[] = []
  private canThink: boolean | null = null
  /** Size of the last conversation sent. */
  private contextTokens = 0
  private readonly total: Usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }

  constructor(private readonly options: OllamaAgentOptions) {
    this.baseUrl = options.baseUrl ?? OLLAMA_URL
    const instruments = options.instruments ?? []
    this.messages = [{ role: 'system', content: systemPrompt(options.map, instruments) }]
    this.tools = createTools(instruments)
  }

  usage(): Usage {
    return { ...this.total }
  }

  async decide(observation: Observation, signal: AbortSignal): Promise<AgentAnswer> {
    this.pushObservation(observation)

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (this.contextTokens + MAX_OUTPUT_TOKENS > CONTEXT_TOKENS) {
        return {
          type: 'stopped',
          detail: "The model's context is full: it would forget the start of the flight.",
        }
      }
      const { message, thinking, doneReason } = await this.request(signal)
      // A cut answer may hold half a command. Nothing from it is kept.
      if (doneReason === 'length') continue

      this.messages.push(message)
      const command = message.tool_calls?.[0]
      if (command) {
        this.pendingCalls = message.tool_calls ?? []
        return toDecision(command, message.content, thinking)
      }
      this.messages.push({
        role: 'user',
        content: 'Choose a command by calling a tool.',
      })
    }
    return { type: 'stopped', detail: 'The model does not give a valid command.' }
  }

  private pushObservation(observation: Observation): void {
    const text = formatObservation(observation)
    const [executed, ...ignored] = this.pendingCalls
    if (!executed) {
      this.messages.push({ role: 'user', content: `Mission: ${this.options.mission}\n\n${text}` })
      return
    }
    this.messages.push(
      { role: 'tool', tool_name: executed.function.name, content: text },
      ...ignored.map((call) => ({
        role: 'tool' as const,
        tool_name: call.function.name,
        content: 'Command ignored: only one per turn.',
      })),
    )
  }

  private async request(signal: AbortSignal): Promise<ChatReply> {
    this.canThink ??= (
      await getCapabilities(this.baseUrl, this.options.model, signal)
    ).includes('thinking')

    // Streamed because a slow computer can take minutes to finish an answer,
    // which is longer than fetch waits for a response to start.
    const response = await call(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      signal,
      body: JSON.stringify({
        model: this.options.model,
        messages: this.messages,
        tools: this.tools,
        stream: true,
        ...(this.canThink && { think: true }),
        options: { num_ctx: CONTEXT_TOKENS, num_predict: MAX_OUTPUT_TOKENS },
      }),
    })

    let content = ''
    let thinking = ''
    const toolCalls: ToolCall[] = []
    let last: ChatChunk = {}
    for await (const chunk of readLines(response)) {
      if (chunk.error) throw new Error(`Ollama error: ${chunk.error}`)
      content += chunk.message?.content ?? ''
      thinking += chunk.message?.thinking ?? ''
      toolCalls.push(...(chunk.message?.tool_calls ?? []))
      last = chunk
    }
    if (!last.done) throw new Error("The answer from Ollama was cut off.")

    const input = last.prompt_eval_count ?? 0
    const output = last.eval_count ?? 0
    this.total.inputTokens += input
    this.total.outputTokens += output
    this.contextTokens = input

    return {
      message: {
        role: 'assistant',
        content,
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      },
      thinking,
      doneReason: last.done_reason,
    }
  }
}

function toDecision(command: ToolCall, content: string, thinking: string): AgentAnswer {
  const { name, arguments: args } = command.function
  const { explanation, ...input } = (
    typeof args === 'object' && args !== null ? args : {}
  ) as Record<string, unknown>
  return {
    type: 'decision',
    decision: {
      name,
      input,
      // Small models often forget the field and explain themselves in the text.
      explanation: typeof explanation === 'string' ? explanation : content.trim(),
      ...(thinking && { reasoning: thinking }),
    },
  }
}

/** Ollama streams one JSON object per line. */
async function* readLines(response: Response): AsyncGenerator<ChatChunk> {
  if (!response.body) return
  let buffer = ''
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + text).split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as ChatChunk
  }
  if (buffer.trim()) yield JSON.parse(buffer) as ChatChunk
}

async function call(url: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    throw new Error("Ollama is not responding. Check that the Ollama app is open.", {
      cause: error,
    })
  }
  if (response.ok) return response
  const body = (await response.json().catch(() => ({}))) as { error?: string }
  throw new Error(`Ollama error: ${body.error ?? response.status}`)
}
