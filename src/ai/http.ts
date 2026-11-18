/**
 * The one place Keepsake talks to the network: a POST to Anthropic's
 * Messages API, with a time limit and polite retries.
 *
 * Retry rules:
 *  - Only temporary problems are retried: no connection, a time-out, a rate
 *    limit (429), or the service being busy or broken (5xx, 529).
 *  - A wrong key, a billing problem, or a bad request is never retried:
 *    trying again cannot fix those.
 *  - Waits grow (about 1s, 2s, 4s) with some randomness ("jitter") so many
 *    devices do not all retry at the same instant. At most 3 retries.
 *  - If the service names a wait (`retry-after`) that is short, it is
 *    honored. If it is long, we stop at once: the person should get a calm
 *    line from Lane now, not a frozen screen.
 */
import { AiError, errorFromResponse } from './errors'

export const API_URL = 'https://api.anthropic.com/v1/messages'
export const API_VERSION = '2026-10-21'

export const MAX_RETRIES = 3
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 8000
/** The longest `retry-after` we are willing to sit through, in seconds. */
const MAX_RETRY_AFTER_SEC = 20

/** Swappable in tests. */
export interface HttpDeps {
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  random: () => number
  isOnline: () => boolean
}

export function browserHttpDeps(): HttpDeps {
  return {
    fetch: (input, init) => globalThis.fetch(input, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  }
}

export interface ApiContentBlock {
  type: string
  text?: string
}

export interface MessagesResponse {
  content: ApiContentBlock[]
  stop_reason: string | null
  usage?: unknown
  model?: string
}

export interface CallOptions {
  apiKey: string
  body: Record<string, unknown>
  timeoutMs: number
  signal?: AbortSignal
  maxRetries?: number
  deps: HttpDeps
}

/** How long to wait before retry number `attempt` (0-based). */
export function backoffDelayMs(attempt: number, random: () => number): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt)
  return Math.round(ceiling * (0.5 + random() / 2))
}

/** Resolve when `wait` ends or `signal` aborts, whichever comes first. */
function abortable(wait: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return wait
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal.aborted) return done()
    signal.addEventListener('abort', done)
    wait.then(done, done)
  })
}

function isMessagesResponse(value: unknown): value is MessagesResponse {
  return !!value && typeof value === 'object' && Array.isArray((value as MessagesResponse).content)
}

async function attemptOnce(options: CallOptions): Promise<MessagesResponse> {
  const { deps, signal } = options
  if (signal?.aborted) throw new AiError('aborted')
  if (!deps.isOnline()) throw new AiError('offline')

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort)

  // The time limit and the cancel button cover the whole exchange, including
  // reading the reply: a reply that stalls halfway must not hang the visit.
  let response: Response
  let body: unknown
  try {
    try {
      response = await deps.fetch(API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': options.apiKey,
          'anthropic-version': API_VERSION,
          // Required by Anthropic for any call made straight from a browser.
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(options.body),
        signal: controller.signal,
      })
    } catch (error) {
      if (signal?.aborted) throw new AiError('aborted')
      if (timedOut) throw new AiError('timeout', { detail: `No answer after ${options.timeoutMs} ms` })
      throw new AiError(deps.isOnline() ? 'network' : 'offline', {
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    try {
      body = await response.json()
    } catch {
      if (signal?.aborted) throw new AiError('aborted')
      if (timedOut) {
        throw new AiError('timeout', { detail: `The answer stopped arriving after ${options.timeoutMs} ms` })
      }
      body = null
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }

  const requestId = response.headers.get('request-id') ?? undefined
  if (!response.ok) {
    throw errorFromResponse(response.status, body, {
      requestId,
      retryAfter: response.headers.get('retry-after'),
    })
  }
  if (!isMessagesResponse(body)) {
    throw new AiError('bad-reply', { requestId, detail: 'The response was not a message.' })
  }
  return body
}

/** POST one Messages request. Resolves with the response or throws `AiError`. */
export async function callMessages(options: CallOptions): Promise<MessagesResponse> {
  const maxRetries = options.maxRetries ?? MAX_RETRIES
  for (let attempt = 0; ; attempt++) {
    try {
      return await attemptOnce(options)
    } catch (error) {
      const failure = error instanceof AiError ? error : new AiError('network', { detail: String(error) })
      if (!failure.retryable || attempt >= maxRetries) throw failure
      const asked = failure.retryAfterSec
      if (asked !== undefined && asked > MAX_RETRY_AFTER_SEC) throw failure
      const wait = Math.max(backoffDelayMs(attempt, options.deps.random), (asked ?? 0) * 1000)
      // Cancelling must not wait out the pause: an emergency stops it at once.
      await abortable(options.deps.sleep(wait), options.signal)
      if (options.signal?.aborted) throw new AiError('aborted')
    }
  }
}
