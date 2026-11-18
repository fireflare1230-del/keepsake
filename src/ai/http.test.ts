// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { AiError } from './errors'
import {
  API_URL,
  API_VERSION,
  MAX_RETRIES,
  backoffDelayMs,
  callMessages,
  type HttpDeps,
} from './http'

const KEY = 'sk-ant-test-not-real'
const GOOD = { content: [{ type: 'text', text: 'hello Walt' }], stop_reason: 'end_turn' }

const ok = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'request-id': 'req_test', ...headers },
  })
const fail = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message }, request_id: 'req_err' }), {
    status,
    headers,
  })

function makeDeps(fetchImpl: typeof fetch, overrides: Partial<HttpDeps> = {}) {
  const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {})
  const deps: HttpDeps = {
    fetch: fetchImpl,
    sleep,
    random: () => 0.5,
    isOnline: () => true,
    ...overrides,
  }
  return { deps, sleep }
}

async function failureOf(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AiError)
    return error as AiError
  }
  throw new Error('expected the call to reject')
}

describe('callMessages', () => {
  it('posts the request with the right headers and returns the parsed body', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ok(GOOD))
    const { deps } = makeDeps(fetchMock)
    const body = { model: 'claude-haiku-5-5', max_tokens: 10 }

    const result = await callMessages({ apiKey: KEY, body, timeoutMs: 1000, deps })

    expect(result).toEqual(GOOD)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect(API_URL).toBe(url)
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      'x-api-key': KEY,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
    })
    expect(API_VERSION).toBe('2026-10-21')
    expect(JSON.parse(init?.body as string)).toEqual(body)
  })

  it('does not retry a bad key', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      fail(401, 'authentication_error', 'invalid x-api-key', { 'request-id': 'req_401' })
    )
    const { deps, sleep } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('bad-key')
    expect(error.status).toBe(401)
    expect(error.requestId).toBe('req_401')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('names a browser-blocked account', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      fail(401, 'authentication_error', 'CORS requests are not allowed for this Organization')
    )
    const { deps } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('browser-blocked')
  })

  it.each([
    [402, 'billing'],
    [403, 'permission'],
    [404, 'model-not-found'],
    [400, 'bad-request'],
  ])('maps %i to %s without retrying', async (status, kind) => {
    const fetchMock = vi.fn<typeof fetch>(async () => fail(status, 'some_error', 'nope'))
    const { deps, sleep } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe(kind)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('retries a 429 with growing waits, then succeeds', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => fail(429, 'rate_limit_error', 'slow down'))
      .mockImplementationOnce(async () => fail(429, 'rate_limit_error', 'slow down'))
      .mockImplementationOnce(async () => ok(GOOD))
    const { deps, sleep } = makeDeps(fetchMock)
    const result = await callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps })
    expect(result).toEqual(GOOD)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    const first = backoffDelayMs(0, deps.random)
    const second = backoffDelayMs(1, deps.random)
    expect(sleep.mock.calls[0][0]).toBe(first)
    expect(sleep.mock.calls[1][0]).toBe(second)
    expect(second).toBeGreaterThan(first)
  })

  it('gives up on a 429 after the maximum number of retries', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => fail(429, 'rate_limit_error', 'slow down'))
    const { deps, sleep } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('rate-limited')
    expect(fetchMock).toHaveBeenCalledTimes(1 + MAX_RETRIES)
    expect(sleep).toHaveBeenCalledTimes(MAX_RETRIES)
  })

  it('honors a short retry-after', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        fail(429, 'rate_limit_error', 'slow down', { 'retry-after': '3' })
      )
      .mockImplementationOnce(async () => ok(GOOD))
    const { deps, sleep } = makeDeps(fetchMock)
    await callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps })
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(3000)
  })

  it('stops at once when retry-after is very long', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      fail(429, 'rate_limit_error', 'slow down', { 'retry-after': '600' })
    )
    const { deps, sleep } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('rate-limited')
    expect(error.retryAfterSec).toBe(600)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it.each([
    [529, 'overloaded_error', 'overloaded'],
    [500, 'api_error', 'server'],
    [504, 'timeout_error', 'timeout'],
  ])('retries a %i as %s', async (status, type, kind) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => fail(status, type, 'try later'))
      .mockImplementationOnce(async () => ok(GOOD))
    const { deps, sleep } = makeDeps(fetchMock)
    await callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledTimes(1)

    const always = vi.fn<typeof fetch>(async () => fail(status, type, 'try later'))
    const second = makeDeps(always)
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps: second.deps })
    )
    expect(error.kind).toBe(kind)
    expect(always).toHaveBeenCalledTimes(1 + MAX_RETRIES)
  })

  it('reports offline without calling fetch or retrying', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ok(GOOD))
    const { deps, sleep } = makeDeps(fetchMock, { isOnline: () => false })
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('offline')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sleep).not.toHaveBeenCalled()
  })

  it('retries a network failure up to the maximum', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch')
    })
    const { deps } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('network')
    expect(fetchMock).toHaveBeenCalledTimes(1 + MAX_RETRIES)
  })

  it('times out when the service does not answer', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          )
        })
    )
    const { deps } = makeDeps(fetchMock)
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 20, maxRetries: 0, deps })
    )
    expect(error.kind).toBe('timeout')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops before calling when the signal is already aborted', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ok(GOOD))
    const { deps } = makeDeps(fetchMock)
    const controller = new AbortController()
    controller.abort()
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, signal: controller.signal, deps })
    )
    expect(error.kind).toBe('aborted')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops when aborted during the backoff wait', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn<typeof fetch>(async () => fail(500, 'api_error', 'oops'))
    const { deps } = makeDeps(fetchMock, {
      sleep: async () => {
        controller.abort()
      },
    })
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, signal: controller.signal, deps })
    )
    expect(error.kind).toBe('aborted')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a 200 whose body is not JSON', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('<html>hi</html>', { status: 200 }))
    const { deps } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('bad-reply')
  })

  it('rejects a 200 with no content array', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ok({ hello: 'world' }))
    const { deps } = makeDeps(fetchMock)
    const error = await failureOf(callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, deps }))
    expect(error.kind).toBe('bad-reply')
  })

  it('makes only one call when maxRetries is 0', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => fail(500, 'api_error', 'oops'))
    const { deps, sleep } = makeDeps(fetchMock)
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 1000, maxRetries: 0, deps })
    )
    expect(error.kind).toBe('server')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })
})

describe('backoffDelayMs', () => {
  it('grows with each attempt', () => {
    const random = () => 0.5
    expect(backoffDelayMs(1, random)).toBeGreaterThan(backoffDelayMs(0, random))
    expect(backoffDelayMs(2, random)).toBeGreaterThan(backoffDelayMs(1, random))
  })

  it('never goes above 8000 ms', () => {
    expect(backoffDelayMs(10, () => 1)).toBe(8000)
    expect(backoffDelayMs(50, () => 1)).toBeLessThanOrEqual(8000)
  })

  it('adds jitter between half and the full ceiling', () => {
    const low = backoffDelayMs(2, () => 0)
    const high = backoffDelayMs(2, () => 1)
    expect(low).not.toBe(high)
    expect(low).toBe(2000)
    expect(high).toBe(4000)
  })
})

describe('callMessages: a reply that stalls halfway', () => {
  it('still gives up at the time limit while the body is being read', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const signal = init?.signal
      // Headers arrive at once; the body never finishes until the request is aborted.
      const stalled = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"content": ['))
          signal?.addEventListener('abort', () =>
            controller.error(new DOMException('Aborted', 'AbortError'))
          )
        },
      })
      return new Response(stalled, { status: 200 })
    })
    const { deps } = makeDeps(fetchImpl)
    const error = await failureOf(
      callMessages({ apiKey: KEY, body: {}, timeoutMs: 20, maxRetries: 0, deps })
    )
    expect(error.kind).toBe('timeout')
  })
})
