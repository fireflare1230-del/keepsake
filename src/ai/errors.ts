/**
 * Everything that can go wrong when talking to the AI, as one error type.
 *
 * Two audiences, two messages:
 *  - The PERSON never sees any of this. They see a calm line from Lane
 *    (`BREATHER_MESSAGE`) and nothing technical, ever.
 *  - The CARETAKER sees `caretakerMessage`: plain English, what happened and
 *    what to do. `detail` holds the technical part (status, request id) for
 *    when they need to ask for help.
 */

export type AiErrorKind =
  | 'no-key'
  | 'not-configured'
  | 'offline'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'bad-key'
  | 'browser-blocked'
  | 'billing'
  | 'permission'
  | 'model-not-found'
  | 'bad-request'
  | 'rate-limited'
  | 'overloaded'
  | 'server'
  | 'refused'
  | 'bad-reply'

const CARETAKER_TEXT: Record<AiErrorKind, string> = {
  'no-key': 'No Anthropic API key has been added yet. Add one in Settings to let Lane talk.',
  'not-configured': 'This way of reaching the AI is not set up in this version of Keepsake.',
  offline: 'This device is not connected to the internet, so Lane could not reply.',
  network: 'Keepsake could not reach the AI service. Check the internet connection.',
  timeout: 'The AI service took too long to answer. This usually passes; try again in a minute.',
  aborted: 'The request was stopped before it finished.',
  'bad-key': 'The Anthropic API key was not accepted. Check it, or make a new one, in Settings.',
  'browser-blocked':
    'This Anthropic account does not allow use straight from a web browser, so Keepsake cannot use this key.',
  billing: 'The Anthropic account has a billing problem. Check the payment details in the Anthropic Console.',
  permission: 'This API key is not allowed to use the chosen AI model.',
  'model-not-found': 'The AI model chosen in Settings was not found. Choose a different one.',
  'bad-request': 'The AI service did not accept the request. A spending limit on the account can also cause this.',
  'rate-limited': 'The Anthropic account has reached a usage limit for now. Wait a little, then try again.',
  overloaded: 'The AI service is very busy right now. Try again in a minute.',
  server: 'The AI service had a problem on its side. Try again in a minute.',
  refused: 'The AI declined to answer that turn, so Lane used a gentle fallback line instead.',
  'bad-reply': 'The AI sent a reply Keepsake could not use, so Lane used a gentle fallback line instead.',
}

/** Worth trying again after a short wait. */
const RETRYABLE: ReadonlySet<AiErrorKind> = new Set([
  'network',
  'timeout',
  'rate-limited',
  'overloaded',
  'server',
])

export interface AiErrorInfo {
  status?: number
  requestId?: string
  /** Technical detail for the caretaker. Never shown to the person. */
  detail?: string
  /** Seconds the service asked us to wait, when it said. */
  retryAfterSec?: number
}

export class AiError extends Error {
  readonly kind: AiErrorKind
  readonly status?: number
  readonly requestId?: string
  readonly detail?: string
  readonly retryAfterSec?: number

  constructor(kind: AiErrorKind, info: AiErrorInfo = {}) {
    super(CARETAKER_TEXT[kind])
    this.name = 'AiError'
    this.kind = kind
    this.status = info.status
    this.requestId = info.requestId
    this.detail = info.detail
    this.retryAfterSec = info.retryAfterSec
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind)
  }

  /** Plain English for the caretaker. */
  get caretakerMessage(): string {
    return CARETAKER_TEXT[this.kind]
  }
}

export function caretakerMessageFor(kind: AiErrorKind): string {
  return CARETAKER_TEXT[kind]
}

/** Turn anything thrown into an AiError, so callers handle one type. */
export function toAiError(error: unknown): AiError {
  if (error instanceof AiError) return error
  return new AiError('network', { detail: error instanceof Error ? error.message : String(error) })
}

/** Map an HTTP error response from the Messages API to an AiError. */
export function errorFromResponse(
  status: number,
  body: unknown,
  headers: { requestId?: string; retryAfter?: string | null }
): AiError {
  const error = (body as { error?: { type?: unknown; message?: unknown } } | null)?.error
  const type = typeof error?.type === 'string' ? error.type : undefined
  const message = typeof error?.message === 'string' ? error.message : undefined
  const bodyRequestId = (body as { request_id?: unknown } | null)?.request_id
  const requestId = headers.requestId ?? (typeof bodyRequestId === 'string' ? bodyRequestId : undefined)
  const retryAfter = Number(headers.retryAfter)
  const info: AiErrorInfo = {
    status,
    requestId,
    detail: [`HTTP ${status}`, type, message].filter(Boolean).join(': '),
    retryAfterSec: headers.retryAfter && Number.isFinite(retryAfter) ? retryAfter : undefined,
  }

  if (status === 401) {
    // A valid key on an account that may not be used from a browser at all.
    const blocked = message?.startsWith('CORS requests are not allowed')
    return new AiError(blocked ? 'browser-blocked' : 'bad-key', info)
  }
  if (status === 402) return new AiError('billing', info)
  if (status === 403) return new AiError('permission', info)
  if (status === 404) return new AiError('model-not-found', info)
  if (status === 429) return new AiError('rate-limited', info)
  if (status === 529 || type === 'overloaded_error') return new AiError('overloaded', info)
  if (status === 408 || status === 504 || type === 'timeout_error') return new AiError('timeout', info)
  if (status >= 500) return new AiError('server', info)
  return new AiError('bad-request', info)
}
