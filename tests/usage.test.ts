import { describe, expect, it } from 'vitest'
import { formatUsage } from '../src/renderer/log'

const usage = {
  inputTokens: 1000,
  outputTokens: 10_000,
  cacheReadTokens: 100_000,
  cacheWriteTokens: 2000,
}
/** toLocaleString uses narrow no-break spaces. */
const format = (model: string) =>
  Object.values(formatUsage(usage, model)).map((text) => text.replace(/\s/g, ' '))

describe('formatUsage', () => {
  it('counts cached tokens as sent, and prices known models', () => {
    // (1000 × 4 + 10,000 × 20 + 100,000 × 0.2 + 2000 × 5) / 1,000,000
    expect(format('claude-opus-5-6')).toEqual([
      '113 000 (≈ 0,23 $)',
      '103 000 envoyés, 10 000 générés',
    ])
  })

  it('shows no cost for a local model', () => {
    expect(format('qwen3.5:9b')).toEqual(['113 000', '103 000 envoyés, 10 000 générés'])
  })
})
