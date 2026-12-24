import type { Usage } from '../core/types'

interface ModelInfo {
  id: string
  label: string
  /** US dollars per million tokens, as of December 2026. */
  price: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export const MODELS = [
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  },
  {
    id: 'claude-opus-4-8',
    label: 'Claude Opus 4.8',
    price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  },
] as const satisfies readonly ModelInfo[]

export const DEFAULT_MODEL: string = MODELS[0].id

export function isKnownModel(id: unknown): id is string {
  return MODELS.some((model) => model.id === id)
}

/** An estimate for display. The invoice is the reference. */
export function estimateCost(modelId: string, usage: Usage): number | null {
  const price = MODELS.find((model) => model.id === modelId)?.price
  if (!price) return null
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  )
}
