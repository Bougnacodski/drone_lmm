import Anthropic from '@anthropic-ai/sdk'
import { COMMAND_SPECS } from '../core/commands'
import { formatObservation, systemPrompt } from '../core/mission'
import type { Observation, Usage, WorldMap } from '../core/types'
import type { Agent, AgentAnswer } from './agent'

const MAX_TOKENS = 16_000
/** Attempts per turn when the output never matches the tool schema. */
const MAX_ATTEMPTS = 3

const TOOLS: Anthropic.Tool[] = COMMAND_SPECS.map((spec) => ({
  name: spec.name,
  description: spec.description,
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      explanation: { type: 'string', description: 'Pourquoi tu choisis cette commande.' },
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
  private pendingCalls: Anthropic.ToolUseBlock[] = []
  private readonly total: Usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }

  constructor(private readonly options: ClaudeAgentOptions) {
    this.system = systemPrompt(options.map)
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
          return { type: 'stopped', detail: 'Le modèle a refusé de continuer.' }
        case 'end_turn':
          if (reminded) return { type: 'stopped', detail: 'Le modèle ne donne plus de commande.' }
          reminded = true
          this.messages.push(
            { role: 'assistant', content: response.content },
            { role: 'user', content: 'Choisis une commande en appelant un outil.' },
          )
          continue
        default:
          return { type: 'stopped', detail: `Réponse interrompue (${response.stop_reason}).` }
      }
    }
    return { type: 'stopped', detail: 'Le modèle ne produit pas de commande valide.' }
  }

  private async request(signal: AbortSignal): Promise<Anthropic.Message> {
    let response: Anthropic.Message
    try {
      response = await this.options.client.messages.create(
        {
          model: this.options.model,
          max_tokens: MAX_TOKENS,
          system: this.system,
          tools: TOOLS,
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
      this.messages.push({ role: 'user', content: `Mission : ${this.options.mission}\n\n${text}` })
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
          content: 'Commande ignorée : une seule par tour.',
          is_error: true,
        })),
      ],
    })
  }

  private toDecision(response: Anthropic.Message): AgentAnswer {
    this.messages.push({ role: 'assistant', content: response.content })
    this.pendingCalls = response.content.filter((block) => block.type === 'tool_use')
    const call = this.pendingCalls[0]
    if (!call) return { type: 'stopped', detail: 'Le modèle ne donne pas de commande.' }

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
  if (error instanceof Anthropic.AuthenticationError) return "Clé d'API refusée."
  if (error instanceof Anthropic.PermissionDeniedError) {
    return "Cette clé d'API n'a pas accès au modèle choisi."
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "Limite d'utilisation de l'API atteinte. Réessaie plus tard."
  }
  if (error instanceof Anthropic.APIConnectionError) return "Impossible de joindre l'API."
  if (error instanceof Anthropic.APIError) return `Erreur de l'API : ${error.message}`
  return error instanceof Error ? error.message : String(error)
}
