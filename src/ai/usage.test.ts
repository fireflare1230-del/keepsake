// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { UsageLog, estimateCostUsd, readUsage, type TokenUsage, type UsageEvent } from './usage'

const zero: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }

function event(overrides: Partial<UsageEvent> = {}): UsageEvent {
  return {
    ...zero,
    kind: 'chat',
    model: 'claude-haiku-5-5',
    costUsd: 0.01,
    at: '2026-11-16T10:00:00.000Z',
    ...overrides,
  }
}

describe('readUsage', () => {
  it('maps the four API fields', () => {
    expect(
      readUsage({
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 40,
      })
    ).toEqual({ inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheCreationTokens: 40 })
  })

  it('treats missing, negative, NaN and non-numbers as 0', () => {
    expect(
      readUsage({ input_tokens: -5, output_tokens: Number.NaN, cache_read_input_tokens: '7' })
    ).toEqual(zero)
    expect(readUsage({})).toEqual(zero)
  })

  it.each([undefined, null, 'oops', 5])('works for %s', (value) => {
    expect(readUsage(value)).toEqual(zero)
  })
})

describe('estimateCostUsd', () => {
  const million = (field: keyof TokenUsage): TokenUsage => ({ ...zero, [field]: 1_000_000 })

  it('prices Haiku 5.5', () => {
    const m = 'claude-haiku-5-5'
    expect(estimateCostUsd(m, million('inputTokens'))).toBeCloseTo(0.1)
    expect(estimateCostUsd(m, million('outputTokens'))).toBeCloseTo(0.5)
    expect(estimateCostUsd(m, million('cacheReadTokens'))).toBeCloseTo(0.01)
    expect(estimateCostUsd(m, million('cacheCreationTokens'))).toBeCloseTo(0.125)
  })

  it('prices Sonnet 5.5', () => {
    const m = 'claude-sonnet-5-5'
    expect(estimateCostUsd(m, million('inputTokens'))).toBeCloseTo(2)
    expect(estimateCostUsd(m, million('outputTokens'))).toBeCloseTo(10)
    expect(estimateCostUsd(m, million('cacheReadTokens'))).toBeCloseTo(0.1)
    expect(estimateCostUsd(m, million('cacheCreationTokens'))).toBeCloseTo(2.5)
  })

  it('is 0 for no tokens and null for an unknown model', () => {
    expect(estimateCostUsd('claude-haiku-5-5', zero)).toBe(0)
    expect(estimateCostUsd('mystery-model', million('inputTokens'))).toBeNull()
  })
})

describe('UsageLog', () => {
  it('records and lists events', () => {
    const log = new UsageLog()
    expect(log.list()).toEqual([])
    const e = event()
    log.record(e)
    expect(log.list()).toEqual([e])
  })

  it('sums totals and flags incomplete cost', () => {
    const log = new UsageLog()
    log.record(event({ inputTokens: 10, outputTokens: 5, costUsd: 0.5 }))
    log.record(event({ inputTokens: 20, cacheReadTokens: 7, cacheCreationTokens: 3, costUsd: 0.25 }))
    expect(log.totals()).toEqual({
      calls: 2,
      inputTokens: 30,
      outputTokens: 5,
      cacheReadTokens: 7,
      cacheCreationTokens: 3,
      costUsd: 0.75,
      costIncomplete: false,
    })
    log.record(event({ model: 'mystery', costUsd: null }))
    const totals = log.totals()
    expect(totals.calls).toBe(3)
    expect(totals.costIncomplete).toBe(true)
    expect(totals.costUsd).toBeCloseTo(0.75)
  })

  it('has empty totals when nothing was recorded', () => {
    const totals = new UsageLog().totals()
    expect(totals.calls).toBe(0)
    expect(totals.costUsd).toBe(0)
    expect(totals.costIncomplete).toBe(false)
  })

  it('notifies subscribers on record and clear, and stops after unsubscribe', () => {
    const log = new UsageLog()
    const listener = vi.fn()
    const unsubscribe = log.subscribe(listener)
    log.record(event())
    expect(listener).toHaveBeenCalledTimes(1)
    log.clear()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(log.list()).toEqual([])
    unsubscribe()
    log.record(event())
    log.clear()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('returns the same array reference until the next record', () => {
    const log = new UsageLog()
    log.record(event())
    const first = log.list()
    expect(log.list()).toBe(first)
    log.record(event())
    expect(log.list()).not.toBe(first)
  })

  it('keeps only the newest events up to its limit', () => {
    const log = new UsageLog(3)
    for (let i = 1; i <= 5; i += 1) log.record(event({ inputTokens: i }))
    expect(log.list().map((e) => e.inputTokens)).toEqual([3, 4, 5])
  })
})
