/**
 * Token and cost accounting.
 *
 * Every AI call reports how many tokens it used, split the way the bill is:
 * fresh input, input read from the prompt cache (cheap), input written to
 * the cache (slightly dearer, once), and output. `usageLog` keeps this
 * session's calls in memory only; the developer cost panel reads it.
 * Nothing here is stored or sent anywhere.
 */

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

export interface UsageEvent extends TokenUsage {
  kind: 'chat' | 'summary' | 'test'
  model: string
  /** Estimated US dollars, or null when the model's price is not known. */
  costUsd: number | null
  at: string
}

interface Price {
  /** US dollars per million tokens. */
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** Verified 2026-11-16 (see docs/ARCHITECTURE.md). Estimates, not invoices. */
export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
}

export function estimateCostUsd(model: string, usage: TokenUsage): number | null {
  const price = PRICES[model]
  if (!price) return null
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheCreationTokens * price.cacheWrite) /
    1_000_000
  )
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0

/** Read the `usage` object from an API response, tolerating missing fields. */
export function readUsage(raw: unknown): TokenUsage {
  const usage = (raw ?? {}) as Record<string, unknown>
  return {
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cacheReadTokens: count(usage.cache_read_input_tokens),
    cacheCreationTokens: count(usage.cache_creation_input_tokens),
  }
}

export interface UsageTotals extends TokenUsage {
  calls: number
  /** Sum of the known costs. */
  costUsd: number
  /** True when at least one call used a model with no known price. */
  costIncomplete: boolean
}

type Listener = () => void

export class UsageLog {
  private events: UsageEvent[] = []
  private listeners = new Set<Listener>()

  constructor(private readonly limit = 200) {}

  record(event: UsageEvent): void {
    this.events = [...this.events, event].slice(-this.limit)
    for (const listener of this.listeners) listener()
  }

  /** A stable array until the next `record`, so React can subscribe to it. */
  list = (): readonly UsageEvent[] => this.events

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  totals(): UsageTotals {
    const totals: UsageTotals = {
      calls: this.events.length,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
      costIncomplete: false,
    }
    for (const event of this.events) {
      totals.inputTokens += event.inputTokens
      totals.outputTokens += event.outputTokens
      totals.cacheReadTokens += event.cacheReadTokens
      totals.cacheCreationTokens += event.cacheCreationTokens
      if (event.costUsd === null) totals.costIncomplete = true
      else totals.costUsd += event.costUsd
    }
    return totals
  }

  clear(): void {
    this.events = []
    for (const listener of this.listeners) listener()
  }
}

/** This browser session's AI calls. In memory only. */
export const usageLog = new UsageLog()
