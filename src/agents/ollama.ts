import type { LocalModel } from '../core/api'
import { commandSpecs } from '../core/commands'
import { formatObservation, systemPrompt } from '../core/mission'
import type { InstrumentId, Observation, Usage, WorldMap } from '../core/types'
import type { Agent, AgentAnswer } from './agent'

const OLLAMA_URL = 'http://127.0.0.1:11434'

interface Limits {
  contextTokens: number
  /** This much room is also kept free in the context. */
  outputTokens: number
}

/**
 * Ollama's default context can be as low as 4,096 tokens, and it silently drops
 * the oldest messages past that. A flight would then go on without part of its
 * history, so a larger window is requested and the flight stops when it is full.
 * The output is limited because small models can think in circles.
 */
const LOCAL_LIMITS: Limits = { contextTokens: 24_576, outputTokens: 4_096 }
/** Cloud models run with their own context size, so this one is only a safety net. */
const CLOUD_LIMITS: Limits = { contextTokens: 128_000, outputTokens: 16_000 }
/** Answers per turn before giving up on getting a command. */
const MAX_ATTEMPTS = 3
const LIST_TIMEOUT_MS = 5_000

interface ToolCall {
  id?: string
  function: { name: string; arguments: unknown }
}

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; thinking?: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_name: string; tool_call_id?: string; content: string }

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
   * Only holds the reasoning for cloud models. Sending it back every turn would
   * fill the context of a local one long before the battery is empty; the
   * explanations stay.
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

/** For the models without tools: Ollama then forces their answer to match this schema. */
const createAnswerSchema = (tools: ReturnType<typeof createTools>): object => ({
  type: 'object',
  properties: {
    explanation: { type: 'string' },
    call: {
      anyOf: tools.map(({ function: { name, parameters } }) => {
        const { explanation: _, ...properties } = parameters.properties
        return {
          type: 'object',
          properties: {
            tool: { type: 'string', enum: [name] },
            input: { type: 'object', properties, required: Object.keys(properties) },
          },
          required: ['tool', 'input'],
        }
      }),
    },
  },
  required: ['explanation', 'call'],
})

const describeJsonCalls = (instruments: readonly InstrumentId[]): string =>
  [
    'To call a tool, answer with a JSON object and nothing else. For example:',
    '{"explanation": "Why you choose this command.", "call": {"tool": "move", "input": {"direction": "north"}}}',
    '',
    'The tools, with the fields of their input:',
    ...commandSpecs(instruments).map(
      ({ name, description, parameters }) =>
        `- ${name}: ${description} Input: ${JSON.stringify(parameters)}`,
    ),
  ].join('\n')

/** Older models may write their reasoning, or a few words, around the object. */
function parseJsonCall(content: string): ToolCall | undefined {
  const text = content.replace(/<think>[\s\S]*?<\/think>/, '')
  try {
    const { explanation, call } = JSON.parse(
      text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1),
    ) as { explanation?: unknown; call: { tool: unknown; input?: object } }
    if (typeof call.tool !== 'string') return undefined
    return { function: { name: call.tool, arguments: { ...call.input, explanation } } }
  } catch {
    return undefined
  }
}

/**
 * Every installed model, with the reason when it cannot pilot the drone, as for
 * the ones that do not write text. Ollama also lists cloud models: they are
 * marked, because the flight is then sent to its servers.
 */
export async function listLocalModels(baseUrl = OLLAMA_URL): Promise<LocalModel[]> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const response = await call(`${baseUrl}/api/tags`, { signal })
  const { models = [] } = (await response.json()) as {
    models?: { name: string; remote_host?: string }[]
  }
  return Promise.all(
    models.map(async ({ name, remote_host }): Promise<LocalModel> => {
      const model: LocalModel = { name, ...(remote_host && { cloud: true }) }
      try {
        const { capabilities } = await describeModel(baseUrl, name, signal)
        const canWrite = capabilities.length === 0 || capabilities.includes('completion')
        return canWrite ? model : { ...model, problem: 'does not write text' }
      } catch {
        // Unknown is not unusable: a flight will show the real error, if there is one.
        return model
      }
    }),
  )
}

interface ModelDescription {
  capabilities: string[]
  isCloud: boolean
}

async function describeModel(
  baseUrl: string,
  model: string,
  signal: AbortSignal,
): Promise<ModelDescription> {
  const response = await call(`${baseUrl}/api/show`, {
    method: 'POST',
    body: JSON.stringify({ model }),
    signal,
  })
  const { capabilities = [], remote_host } = (await response.json()) as {
    capabilities?: string[]
    remote_host?: string
  }
  return { capabilities, isCloud: Boolean(remote_host) }
}

export interface OllamaAgentOptions {
  model: string
  mission: string
  map: WorldMap
  instruments?: InstrumentId[]
  /** Another drone flies in the same area. */
  isShared?: boolean
  baseUrl?: string
}

/**
 * Pilots the drone with a model served by Ollama, on this computer or in its
 * cloud, one command per turn. Models without tools give their commands as JSON instead.
 */
export class OllamaAgent implements Agent {
  private readonly messages: ChatMessage[] = []
  private readonly baseUrl: string
  private readonly tools: ReturnType<typeof createTools>
  private pendingCalls: ToolCall[] = []
  /** What the model can do. Known once the first turn starts. */
  private description: ModelDescription | null = null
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
    this.tools = createTools(options.instruments ?? [])
  }

  usage(): Usage {
    return { ...this.total }
  }

  async decide(observation: Observation, signal: AbortSignal): Promise<AgentAnswer> {
    this.description ??= await this.begin(signal)
    const usesTools = this.description.capabilities.includes('tools')
    const limits = this.description.isCloud ? CLOUD_LIMITS : LOCAL_LIMITS
    this.pushObservation(observation)

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (this.contextTokens + limits.outputTokens > limits.contextTokens) {
        return {
          type: 'stopped',
          detail: "The model's context is full: it would forget the start of the flight.",
        }
      }
      const { message, thinking, doneReason } = await this.request(this.description, limits, signal)
      // A cut answer may hold half a command. Nothing from it is kept.
      if (doneReason === 'length') continue

      this.messages.push(message)
      const command = usesTools ? message.tool_calls?.[0] : parseJsonCall(message.content)
      if (command) {
        this.pendingCalls = message.tool_calls ?? []
        return toDecision(command, message.content, thinking)
      }
      this.messages.push({
        role: 'user',
        content: usesTools
          ? 'Choose a command by calling a tool.'
          : 'Answer only with the JSON object of a tool call.',
      })
    }
    return { type: 'stopped', detail: 'The model does not give a valid command.' }
  }

  private async begin(signal: AbortSignal): Promise<ModelDescription> {
    const { model, map, instruments = [], isShared } = this.options
    const description = await describeModel(this.baseUrl, model, signal)
    const rules = systemPrompt(map, instruments, isShared)
    const content = description.capabilities.includes('tools')
      ? rules
      : `${rules}\n\n${describeJsonCalls(instruments)}`
    this.messages.push({ role: 'system', content })
    return description
  }

  private pushObservation(observation: Observation): void {
    const text = formatObservation(observation)
    const [executed, ...ignored] = this.pendingCalls
    if (!executed) {
      const isFirst = this.messages.length === 1
      this.messages.push({
        role: 'user',
        content: isFirst ? `Mission: ${this.options.mission}\n\n${text}` : text,
      })
      return
    }
    this.messages.push(
      toToolMessage(executed, text),
      ...ignored.map((call) => toToolMessage(call, 'Command ignored: only one per turn.')),
    )
  }

  private async request(
    { capabilities, isCloud }: ModelDescription,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<ChatReply> {
    // Ollama's cloud does not support answer schemas. The prompt still asks for JSON.
    const format = isCloud ? {} : { format: createAnswerSchema(this.tools) }
    // Streamed because a slow computer can take minutes to finish an answer,
    // which is longer than fetch waits for a response to start.
    const response = await call(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      signal,
      body: JSON.stringify({
        model: this.options.model,
        messages: this.messages,
        ...(capabilities.includes('tools') ? { tools: this.tools } : format),
        stream: true,
        ...(capabilities.includes('thinking') && { think: true }),
        options: {
          ...(!isCloud && { num_ctx: limits.contextTokens }),
          num_predict: limits.outputTokens,
        },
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
        ...(isCloud && thinking && { thinking }),
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      },
      thinking,
      doneReason: last.done_reason,
    }
  }
}

function toToolMessage(call: ToolCall, content: string): ChatMessage {
  return {
    role: 'tool',
    tool_name: call.function.name,
    ...(call.id && { tool_call_id: call.id }),
    content,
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
  if (response.status === 401) {
    throw new Error('Cloud models need an Ollama account. Run "ollama signin" in a terminal.')
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string }
  throw new Error(`Ollama error: ${body.error ?? response.status}`)
}
