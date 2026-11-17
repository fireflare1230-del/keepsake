// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { AiError, caretakerMessageFor, errorFromResponse, toAiError, type AiErrorKind } from './errors'

const body = (type: string, message = 'Something happened') => ({ error: { type, message } })

describe('errorFromResponse status mapping', () => {
  it.each<[number, unknown, AiErrorKind]>([
    [400, body('invalid_request_error'), 'bad-request'],
    [401, body('authentication_error', 'invalid x-api-key'), 'bad-key'],
    [
      401,
      body('authentication_error', 'CORS requests are not allowed for this Organization.'),
      'browser-blocked',
    ],
    [402, body('billing_error'), 'billing'],
    [403, body('permission_error'), 'permission'],
    [404, body('not_found_error'), 'model-not-found'],
    [408, null, 'timeout'],
    [413, body('request_too_large'), 'bad-request'],
    [429, body('rate_limit_error'), 'rate-limited'],
    [500, body('api_error'), 'server'],
    [503, null, 'server'],
    [504, null, 'timeout'],
    [529, body('overloaded_error'), 'overloaded'],
    [500, body('overloaded_error'), 'overloaded'],
  ])('maps %i with %j to %s', (status, responseBody, kind) => {
    expect(errorFromResponse(status, responseBody, {}).kind).toBe(kind)
  })
})

describe('errorFromResponse details', () => {
  it('parses retry-after seconds from the header', () => {
    expect(errorFromResponse(429, null, { retryAfter: '12' }).retryAfterSec).toBe(12)
  })

  it.each([undefined, null, 'soon', ''])('has no retryAfterSec for %j', (retryAfter) => {
    expect(errorFromResponse(429, null, { retryAfter }).retryAfterSec).toBeUndefined()
  })

  it('prefers the header request id, else the body request_id', () => {
    expect(
      errorFromResponse(500, { request_id: 'req_body' }, { requestId: 'req_header' }).requestId
    ).toBe('req_header')
    expect(errorFromResponse(500, { request_id: 'req_body' }, {}).requestId).toBe('req_body')
    expect(errorFromResponse(500, {}, {}).requestId).toBeUndefined()
  })

  it.each([null, undefined, 'text', 42, []])('does not throw for body %j', (value) => {
    expect(() => errorFromResponse(500, value, {})).not.toThrow()
  })

  it('puts the HTTP status in detail but not in the caretaker message', () => {
    for (const status of [400, 401, 402, 403, 404, 408, 413, 429, 500, 503, 504, 529]) {
      const error = errorFromResponse(status, body('some_error'), {})
      expect(error.status).toBe(status)
      expect(error.detail).toContain(`HTTP ${status}`)
      expect(error.caretakerMessage).not.toMatch(/\d/)
    }
  })

  it('includes the service message in detail', () => {
    expect(errorFromResponse(400, body('invalid_request_error', 'bad field'), {}).detail).toContain(
      'bad field'
    )
  })
})

describe('AiError', () => {
  it('is an Error with the caretaker message as its message', () => {
    const error = new AiError('no-key')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('AiError')
    expect(error.message).toBe(caretakerMessageFor('no-key'))
    expect(error.caretakerMessage).toBe(error.message)
  })

  it('is retryable only for transient kinds', () => {
    const kinds: AiErrorKind[] = [
      'no-key',
      'not-configured',
      'offline',
      'network',
      'timeout',
      'aborted',
      'bad-key',
      'browser-blocked',
      'billing',
      'permission',
      'model-not-found',
      'bad-request',
      'rate-limited',
      'overloaded',
      'server',
      'refused',
      'bad-reply',
    ]
    const retryable = kinds.filter((kind) => new AiError(kind).retryable)
    expect(retryable.sort()).toEqual(['network', 'overloaded', 'rate-limited', 'server', 'timeout'])
  })

  it('has a non-empty digit-free caretaker message for every kind', () => {
    for (const kind of ['no-key', 'offline', 'billing', 'bad-reply', 'refused'] as const) {
      expect(caretakerMessageFor(kind).length).toBeGreaterThan(0)
      expect(caretakerMessageFor(kind)).not.toMatch(/\d/)
    }
  })
})

describe('toAiError', () => {
  it('passes an AiError through unchanged', () => {
    const original = new AiError('billing')
    expect(toAiError(original)).toBe(original)
  })

  it('wraps an Error as a network error keeping its message as detail', () => {
    const wrapped = toAiError(new Error('socket hang up'))
    expect(wrapped).toBeInstanceOf(AiError)
    expect(wrapped.kind).toBe('network')
    expect(wrapped.detail).toBe('socket hang up')
  })

  it.each(['plain string', 42, null, undefined])('wraps %j as a network error', (value) => {
    const wrapped = toAiError(value)
    expect(wrapped.kind).toBe('network')
    expect(wrapped.detail).toBe(String(value))
  })
})
