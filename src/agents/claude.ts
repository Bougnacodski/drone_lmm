import Anthropic from '@anthropic-ai/sdk'
import { commandSpecs } from '../core/commands'
import { formatObservation, systemPrompt } from '../core/mission'
import type { InstrumentId, Observation, Usage, WorldMap } from '../core/types'
import type { Agent, AgentAnswer } from './agent'

const MAX_TOKENS = 16_000
/** Attempts per turn when the output never matches the tool schema. */
const MAX_ATTEMPTS = 3

const createTools = (instruments: readonly InstrumentId[]): Anthropic.Tool[] =>
  commandSpecs(instruments).map((spec) => ({
    name: spec.name,
    description: spec.description,
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        explanation: { type: 'string', description: 'Why you choose this command.' },
        ...spec.parameters,
      },
      required: ['explanation', ...Object.keys(spec.parameters)],
      additionalProperties: false,
    },
  }))

/** The part of the SDK client used here, so that tests can replace it. */
export interface MessagesClient {
  messages: {
    create(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: { signal?: AbortSignal },
    ): Promise<Anthropic.Message>
  }
}

export interface ClaudeAgentOptions {
  client: MessagesClient
  model: string
  mission: string
  map: WorldMap
  instruments?: InstrumentId[]
  /** Another drone flies in the same area. */
  isShared?: boolean
}

/**
 * Pilots the drone with Claude, one tool call per turn.
 *
 * The history only ever grows: the API rejects thinking blocks whose earlier
 * conversation was edited, and an unchanged prefix is also what makes caching
 * work.
 *
 * No fallback model is configured on purpose. Another model taking over in the
 * middle of a flight would make the experiment meaningless, so a refusal ends
 * the flight and is recorded as such.
 */
export class ClaudeAgent implements Agent {
  private readonly messages: Anthropic.MessageParam[] = []
  private readonly system: string
  private readonly tools: Anthropic.Tool[]
  private pendingCalls: Anthropic.ToolUseBlock[] = []
  private readonly total: Usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }

  constructor(private readonly options: ClaudeAgentOptions) {
    const instruments = options.instruments ?? []
    this.system = systemPrompt(options.map, instruments, options.isShared)
    this.tools = createTools(instruments)
  }

  usage(): Usage {
    return { ...this.total }
  }

  async decide(observation: Observation, signal: AbortSignal): Promise<AgentAnswer> {
    this.pushObservation(observation)

    let reminded = false
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const response = await this.request(signal)

      switch (response.stop_reason) {
        case 'tool_use':
          return this.toDecision(response)
        case 'schema_enforcement_failed':
          continue // Nothing from this response is kept.
        case 'refusal':
          return { type: 'stopped', detail: 'The model refused to continue.' }
        case 'end_turn':
          if (reminded) return { type: 'stopped', detail: 'The model no longer gives commands.' }
          reminded = true
          this.messages.push(
            { role: 'assistant', content: response.content },
            { role: 'user', content: 'Choose a command by calling a tool.' },
          )
          continue
        default:
          return { type: 'stopped', detail: `Answer cut off (${response.stop_reason}).` }
      }
    }
    return { type: 'stopped', detail: 'The model does not give a valid command.' }
  }

  private async request(signal: AbortSignal): Promise<Anthropic.Message> {
    let response: Anthropic.Message
    try {
      response = await this.options.client.messages.create(
        {
          model: this.options.model,
          max_tokens: MAX_TOKENS,
          system: this.system,
          tools: this.tools,
          tool_choice: { type: 'auto', disable_parallel_tool_use: true },
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: 'medium' },
          cache_control: { type: 'ephemeral' },
          messages: this.messages,
        },
        { signal },
      )
    } catch (error) {
      throw new Error(describeError(error), { cause: error })
    }
    this.total.inputTokens += response.usage.input_tokens
    this.total.outputTokens += response.usage.output_tokens
    this.total.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0
    this.total.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0
    return response
  }

  private pushObservation(observation: Observation): void {
    const text = formatObservation(observation)
    const [executed, ...ignored] = this.pendingCalls
    if (!executed) {
      this.messages.push({ role: 'user', content: `Mission: ${this.options.mission}\n\n${text}` })
      return
    }
    // Every call needs a result, even if a second one slipped through.
    this.messages.push({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: executed.id,
          content: text,
          is_error: !observation.ok,
        },
        ...ignored.map((call) => ({
          type: 'tool_result' as const,
          tool_use_id: call.id,
          content: 'Command ignored: only one per turn.',
          is_error: true,
        })),
      ],
    })
  }

  private toDecision(response: Anthropic.Message): AgentAnswer {
    this.messages.push({ role: 'assistant', content: response.content })
    this.pendingCalls = response.content.filter((block) => block.type === 'tool_use')
    const call = this.pendingCalls[0]
    if (!call) return { type: 'stopped', detail: 'The model gave no command.' }

    const { explanation, ...input } = call.input as Record<string, unknown>
    const reasoning = response.content
      .flatMap((block) => (block.type === 'thinking' && block.thinking ? [block.thinking] : []))
      .join('\n\n')
    return {
      type: 'decision',
      decision: {
        name: call.name,
        input,
        explanation: typeof explanation === 'string' ? explanation : '',
        ...(reasoning && { reasoning }),
      },
    }
  }
}

function describeError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'API key rejected.'
  if (error instanceof Anthropic.PermissionDeniedError) {
    return 'This API key has no access to the chosen model.'
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'API rate limit reached. Try again later.'
  }
  if (error instanceof Anthropic.APIConnectionError) return 'Cannot reach the API.'
  if (error instanceof Anthropic.APIError) return `API error: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}
