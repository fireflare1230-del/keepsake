/**
 * DirectBrowserProvider: the browser calls Anthropic's Messages API itself,
 * using the caretaker's own API key. Nothing passes through any server of
 * ours, because there is none.
 *
 * Request shape for a chat turn (see docs/ARCHITECTURE.md §5 for the facts):
 *
 *   system[0]  Lane's rules                     same for everyone
 *   system[1]  the person's profile             + cache_control  <- cached
 *   messages   this visit's turns, append-only  top-level cache_control
 *   output_config.format  the LaneTurn JSON schema (structured output)
 *   output_config.effort  low
 *
 * Everything up to the profile is identical on every turn of a visit, so
 * the service reads it from its cache at a tenth of the price or less.
 */
import { DEFAULT_LANE_MODEL, DEFAULT_SUMMARY_MODEL, type VisitSummary } from '../data/schemas'
import { AiError, toAiError } from './errors'
import { browserHttpDeps, callMessages, type HttpDeps, type MessagesResponse } from './http'
import { LANE_TURN_JSON_SCHEMA, parseLaneTurn, type LaneTurn } from './laneTurn'
import { buildMessages } from './messages'
import type { AiProvider, ChatContext, KeyTestResult, SummaryRequest } from './types'
import { estimateCostUsd, readUsage, usageLog, type UsageEvent } from './usage'
import { VISIT_SUMMARY_JSON_SCHEMA, parseAiVisitSummary, toStoredSummary } from './visitSummary'

const EPHEMERAL = { type: 'ephemeral' } as const

/** Room for a short reply plus the model's own (hidden) thinking. */
const CHAT_MAX_TOKENS = 2048
const SUMMARY_MAX_TOKENS = 4096
/**
 * The person is waiting for each chat turn, so a slow turn gives up sooner
 * and retries only once: at worst about 40 seconds before a calm scripted
 * line, instead of minutes. Summaries run after the visit and can wait.
 */
const CHAT_TIMEOUT_MS = 20_000
const CHAT_MAX_RETRIES = 1
const SUMMARY_TIMEOUT_MS = 90_000
const TEST_TIMEOUT_MS = 20_000

export interface DirectBrowserOptions {
  apiKey: string
  laneModel?: string
  summaryModel?: string
  /** Called after every successful call. Defaults to the session usage log. */
  onUsage?: (event: UsageEvent) => void
  /** Network, clock, and randomness, swappable in tests. */
  deps?: Partial<HttpDeps>
}

/** The reply's text. Thinking blocks may come first, so read blocks by type. */
function replyText(response: MessagesResponse): string {
  return response.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

export class DirectBrowserProvider implements AiProvider {
  private readonly apiKey: string
  private readonly laneModel: string
  private readonly summaryModel: string
  private readonly onUsage: (event: UsageEvent) => void
  private readonly deps: HttpDeps

  constructor(options: DirectBrowserOptions) {
    this.apiKey = options.apiKey.trim()
    this.laneModel = options.laneModel || DEFAULT_LANE_MODEL
    this.summaryModel = options.summaryModel || DEFAULT_SUMMARY_MODEL
    this.onUsage = options.onUsage ?? ((event) => usageLog.record(event))
    this.deps = { ...browserHttpDeps(), ...options.deps }
  }

  async chatTurn(context: ChatContext): Promise<LaneTurn> {
    const body = {
      model: this.laneModel,
      max_tokens: CHAT_MAX_TOKENS,
      system: [
        { type: 'text', text: context.instructions },
        // The end of the part that never changes during a visit.
        { type: 'text', text: context.profile, cache_control: EPHEMERAL },
      ],
      messages: buildMessages(context.turns),
      // Also cache the conversation so far; the mark moves forward each turn.
      cache_control: EPHEMERAL,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: LANE_TURN_JSON_SCHEMA },
      },
    }
    return this.structured('chat', body, CHAT_TIMEOUT_MS, context.signal, parseLaneTurn, CHAT_MAX_RETRIES)
  }

  async summarizeVisit(request: SummaryRequest): Promise<VisitSummary> {
    const body = {
      model: this.summaryModel,
      max_tokens: SUMMARY_MAX_TOKENS,
      system: [{ type: 'text', text: request.instructions }],
      messages: [{ role: 'user', content: [{ type: 'text', text: request.visitText }] }],
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: VISIT_SUMMARY_JSON_SCHEMA },
      },
    }
    const summary = await this.structured(
      'summary',
      body,
      SUMMARY_TIMEOUT_MS,
      request.signal,
      parseAiVisitSummary
    )
    return toStoredSummary(summary)
  }

  async testKey(): Promise<KeyTestResult> {
    if (!this.apiKey) return { ok: false, message: new AiError('no-key').caretakerMessage }
    try {
      const response = await this.send(
        'test',
        {
          model: this.laneModel,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
          output_config: { effort: 'low' },
        },
        TEST_TIMEOUT_MS,
        undefined,
        1
      )
      // Any answer at all, even one cut short, proves the key and model work.
      void response
      return { ok: true, message: 'The key works. Lane is ready to talk.' }
    } catch (error) {
      return { ok: false, message: toAiError(error).caretakerMessage }
    }
  }

  /**
   * Send a request whose answer must fit a schema. If the answer does not
   * fit (or was cut off), ask once more; if it still does not, give up with
   * `bad-reply` so the caller can show a safe canned line instead.
   */
  private async structured<T>(
    kind: UsageEvent['kind'],
    body: Record<string, unknown> & { model: string },
    timeoutMs: number,
    signal: AbortSignal | undefined,
    parse: (raw: unknown) => T,
    maxRetries?: number
  ): Promise<T> {
    let lastProblem = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await this.send(kind, body, timeoutMs, signal, maxRetries)
      if (response.stop_reason === 'refusal') {
        // Asking the same thing again would be declined again.
        throw new AiError('refused', { detail: 'The model declined this request.' })
      }
      try {
        return parse(JSON.parse(replyText(response)))
      } catch (error) {
        lastProblem =
          response.stop_reason === 'max_tokens'
            ? 'The reply was cut off before it finished.'
            : error instanceof Error
              ? error.message.slice(0, 300)
              : String(error)
      }
    }
    throw new AiError('bad-reply', { detail: lastProblem })
  }

  private async send(
    kind: UsageEvent['kind'],
    body: Record<string, unknown> & { model: string },
    timeoutMs: number,
    signal?: AbortSignal,
    maxRetries?: number
  ): Promise<MessagesResponse> {
    if (!this.apiKey) throw new AiError('no-key')
    const response = await callMessages({
      apiKey: this.apiKey,
      body,
      timeoutMs,
      signal,
      maxRetries,
      deps: this.deps,
    })
    const usage = readUsage(response.usage)
    this.onUsage({
      kind,
      model: body.model,
      ...usage,
      costUsd: estimateCostUsd(body.model, usage),
      at: new Date().toISOString(),
    })
    return response
  }
}
