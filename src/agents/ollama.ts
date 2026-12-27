import type { LlmModel } from '../core/api'
import type { CommandSpec } from '../core/commands'
import type { Usage } from '../core/types'
import type { AgentAnswer, Brief, Conversation } from './agent'

const OLLAMA_URL = 'http://127.0.0.1:11434'

export interface OllamaRequest {
  /** Sent with POST when there is one. */
  body?: string
  signal: AbortSignal
}

/** Reaches one Ollama: on this computer, or behind the daemon of another one. */
export type OllamaTransport = (path: string, request: OllamaRequest) => Promise<Response>

export const localOllama =
  (baseUrl = OLLAMA_URL): OllamaTransport =>
  async (path, { body, signal }) => {
    try {
      return await fetch(baseUrl + path, { method: body === undefined ? 'GET' : 'POST', body, signal })
    } catch (error) {
      throw new Error('Ollama is not responding. Check that the Ollama app is open.', {
        cause: error,
      })
    }
  }

interface Limits {
  contextTokens: number
  /** This much room is also kept free in the context. */
  outputTokens: number
}

/**
 * Ollama's default context can be as low as 4,096 tokens, and it silently drops
 * the oldest messages past that. A flight would then go on without part of its
 * history, so a larger window is requested and the flight stops when it is full.
 * The longest flight seen used 20,119 tokens for 111 decisions, out of 150 allowed.
 * The output is limited because small models can think in circles.
 */
const LOCAL_LIMITS: Limits = { contextTokens: 32_768, outputTokens: 4_096 }
/** Cloud models run with their own context size, so this one is only a safety net. */
const CLOUD_LIMITS: Limits = { contextTokens: 128_000, outputTokens: 16_000 }
/** Answers per turn before giving up on getting a command. */
const MAX_ATTEMPTS = 3
const LIST_TIMEOUT_MS = 5_000

class OllamaError extends Error {
  constructor(detail: string) {
    super(`Ollama error: ${detail}`)
  }
}

/**
 * Ollama reads the tool calls in the text of the model, and fails when it cannot. That
 * is a mistake of the model, unlike the other errors, so the model gets another chance.
 */
const MALFORMED_CALL =
  /XML syntax error|expected element type|pars(?:e|ing) (?:the )?(?:tool|function) call|invalid character .+ (?:looking for|after|in) /i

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
   * explanations stay. The same goes for the text that a local model writes next to
   * its command: without reasoning, some models think there instead.
   */
  message: ChatMessage & { role: 'assistant' }
  thinking: string
  doneReason: string | undefined
}

const createTools = (specs: readonly CommandSpec[]) =>
  specs.map((spec) => ({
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

const describeJsonCalls = (specs: readonly CommandSpec[]): string =>
  [
    'To call a tool, answer with a JSON object and nothing else. For example:',
    `{"explanation": "Why you choose this command.", "call": ${JSON.stringify(exampleOf(specs))}}`,
    '',
    'The tools, with the fields of their input:',
    ...specs.map(
      ({ name, description, parameters }) =>
        `- ${name}: ${description} Input: ${JSON.stringify(parameters)}`,
    ),
  ].join('\n')

/** With a field, so that the model sees where the input goes. */
function exampleOf(specs: readonly CommandSpec[]): object {
  const has = (tool: string): boolean => specs.some(({ name }) => name === tool)
  if (has('move')) return { tool: 'move', input: { direction: 'north' } }
  if (has('go_to')) return { tool: 'go_to', input: { x: 0, y: 0, photo: false } }
  return { tool: 'send_message', input: { to: 'all', text: 'Hello.' } }
}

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
export async function listModels(transport = localOllama()): Promise<LlmModel[]> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const response = await call(transport, '/api/tags', { signal })
  const { models = [] } = (await response.json()) as {
    models?: { name: string; remote_host?: string }[]
  }
  return Promise.all(
    models.map(async ({ name, remote_host }): Promise<LlmModel> => {
      const model: LlmModel = { name, ...(remote_host && { cloud: true }) }
      try {
        const { capabilities } = await describeModel(transport, name, signal)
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
  transport: OllamaTransport,
  model: string,
  signal: AbortSignal,
): Promise<ModelDescription> {
  const response = await call(transport, '/api/show', {
    body: JSON.stringify({ model }),
    signal,
  })
  const { capabilities = [], remote_host } = (await response.json()) as {
    capabilities?: string[]
    remote_host?: string
  }
  return { capabilities, isCloud: Boolean(remote_host) }
}

export interface OllamaOptions extends Brief {
  model: string
  /** false for quicker answers, without reasoning first. */
  thinking?: boolean
  transport?: OllamaTransport
}

/**
 * Flies a drone or assists the operator with a model served by Ollama, on this
 * computer, on another one or in its cloud, one command per turn. Models without tools give their commands as JSON instead.
 */
export class OllamaConversation implements Conversation {
  private readonly messages: ChatMessage[] = []
  private readonly transport: OllamaTransport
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
    rejectedAnswers: 0,
  }

  constructor(private readonly options: OllamaOptions) {
    this.transport = options.transport ?? localOllama()
    this.tools = createTools(options.tools)
  }

  usage(): Usage {
    return { ...this.total }
  }

  async ask(text: string, _ok: boolean, signal: AbortSignal): Promise<AgentAnswer> {
    this.description ??= await this.begin(signal)
    const usesTools = this.description.capabilities.includes('tools')
    const limits = this.description.isCloud ? CLOUD_LIMITS : LOCAL_LIMITS
    this.pushText(text)

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (this.contextTokens + limits.outputTokens > limits.contextTokens) {
        return {
          type: 'stopped',
          detail: "The model's context is full: it would forget the start of the flight.",
        }
      }
      const reply = await this.request(this.description, limits, signal)
      // A cut or malformed answer may hold half a command. Nothing from it is kept.
      if (!reply || reply.doneReason === 'length') {
        this.total.rejectedAnswers!++
        continue
      }
      const { message, thinking } = reply

      const command = usesTools ? message.tool_calls?.[0] : parseJsonCall(message.content)
      if (command) {
        const answer = toDecision(command, message.content, thinking, usesTools)
        const isLocalNote = usesTools && !this.description.isCloud && hasExplanation(command)
        this.messages.push(isLocalNote ? { ...message, content: '' } : message)
        this.pendingCalls = message.tool_calls ?? []
        return answer
      }
      this.messages.push(message)
      this.total.rejectedAnswers!++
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
    const { model, system, tools } = this.options
    const description = await describeModel(this.transport, model, signal)
    const content = description.capabilities.includes('tools')
      ? system
      : `${system}\n\n${describeJsonCalls(tools)}`
    this.messages.push({ role: 'system', content })
    return description
  }

  private pushText(text: string): void {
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

  /** null when Ollama could not read the command that the model wrote. */
  private async request(
    ...parameters: Parameters<OllamaConversation['send']>
  ): Promise<ChatReply | null> {
    try {
      return await this.send(...parameters)
    } catch (error) {
      if (error instanceof OllamaError && MALFORMED_CALL.test(error.message)) return null
      throw error
    }
  }

  private async send(
    { capabilities, isCloud }: ModelDescription,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<ChatReply> {
    // Ollama's cloud does not support answer schemas. The prompt still asks for JSON.
    const format = isCloud ? {} : { format: createAnswerSchema(this.tools) }
    // Streamed because a slow computer can take minutes to finish an answer,
    // which is longer than fetch waits for a response to start.
    const response = await call(this.transport, '/api/chat', {
      signal,
      body: JSON.stringify({
        model: this.options.model,
        messages: this.messages,
        ...(capabilities.includes('tools') ? { tools: this.tools } : format),
        stream: true,
        ...(capabilities.includes('thinking') && { think: this.options.thinking ?? true }),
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
      if (chunk.error) throw new OllamaError(chunk.error)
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

const hasExplanation = ({ function: { arguments: args } }: ToolCall): boolean =>
  typeof (args as { explanation?: unknown } | null)?.explanation === 'string'

function toDecision(
  command: ToolCall,
  content: string,
  thinking: string,
  usesTools: boolean,
): AgentAnswer {
  const { name, arguments: args } = command.function
  const { explanation, ...input } = (
    typeof args === 'object' && args !== null ? args : {}
  ) as Record<string, unknown>
  // With JSON answers, the text is the command itself.
  const notes = usesTools && hasExplanation(command) ? content.trim() : ''
  const reasoning = [thinking, notes].filter(Boolean).join('\n\n')
  return {
    type: 'decision',
    decision: {
      name,
      input,
      // Small models often forget the field and explain themselves in the text.
      explanation: typeof explanation === 'string' ? explanation : content.trim(),
      ...(reasoning && { reasoning }),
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

async function call(
  transport: OllamaTransport,
  path: string,
  request: OllamaRequest,
): Promise<Response> {
  const response = await transport(path, request)
  if (response.ok) return response
  if (response.status === 401) {
    throw new Error('Cloud models need an Ollama account. Run "ollama signin" in a terminal.')
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string }
  throw new OllamaError(body.error ?? String(response.status))
}
