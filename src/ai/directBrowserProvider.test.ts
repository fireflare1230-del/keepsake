// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { DirectBrowserProvider } from './directBrowserProvider'
import { AiError } from './errors'
import { LANE_TURN_JSON_SCHEMA, serializeLaneTurn, type LaneTurn } from './laneTurn'
import type { HttpDeps } from './http'
import type { UsageEvent } from './usage'
import { VISIT_SUMMARY_JSON_SCHEMA } from './visitSummary'

const KEY = 'sk-ant-test-not-real'

const laneTurn: LaneTurn = {
  track: 'reminiscence',
  distress: { level: 'none', reason: null },
  memoryTopic: 'the truck',
  srt: null,
  message: 'That sounds lovely, Walt. What did the cab smell like?',
  quickReplies: ['Like coffee', 'Like diesel', "I'm not sure", "I'd like to stop"],
  engagementSignal: 4,
}

const USAGE = {
  input_tokens: 12,
  output_tokens: 40,
  cache_read_input_tokens: 900,
  cache_creation_input_tokens: 0,
}

const ok = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'request-id': 'req_test', ...headers } })
const fail = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message }, request_id: 'req_err' }), {
    status,
    headers,
  })

const reply = (text: string, stop_reason = 'end_turn', model = 'claude-haiku-5-5') => ({
  content: [
    { type: 'thinking', thinking: '' },
    { type: 'text', text },
  ],
  stop_reason,
  model,
  usage: USAGE,
})
const laneReply = (turn: unknown = laneTurn) => reply(JSON.stringify(turn))

const summaryJson = {
  overview: 'Walt enjoyed talking about his truck.',
  highlights: ['One', 'Two', 'Three', 'Four', 'Five'],
  moodArc: 'Warm and relaxed throughout.',
  topicsThatSparkedJoy: ['the truck'],
  topicsToRevisit: [],
  distressNotes: [],
  srtProgress: null,
  engagement: 4,
  suggestedNextPrompt: null,
}

function setup(
  responses: Array<() => Response>,
  options: { laneModel?: string; apiKey?: string; isOnline?: () => boolean } = {}
) {
  let call = 0
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const make = responses[Math.min(call, responses.length - 1)]
    call += 1
    return make()
  })
  const deps: HttpDeps = {
    fetch: fetchMock,
    sleep: vi.fn(async () => {}),
    random: () => 0.5,
    isOnline: options.isOnline ?? (() => true),
  }
  const events: UsageEvent[] = []
  const provider = new DirectBrowserProvider({
    apiKey: options.apiKey ?? KEY,
    laneModel: options.laneModel,
    onUsage: (event) => events.push(event),
    deps,
  })
  return { provider, fetchMock, events }
}

const bodyOf = (fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, index = 0) =>
  JSON.parse(fetchMock.mock.calls[index][1]?.body as string) as Record<string, unknown> & {
    system: Array<{ type: string; text: string; cache_control?: unknown }>
    messages: Array<{ role: string; content: unknown }>
    output_config: { effort: string; format?: unknown }
    max_tokens: number
  }

const context = {
  instructions: 'You are Lane, an AI companion.',
  profile: 'Walt, 84, retired truck driver.',
  turns: [{ role: 'person' as const, text: 'Hello' }],
}

async function rejection(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AiError)
    return error as AiError
  }
  throw new Error('expected rejection')
}

describe('DirectBrowserProvider.chatTurn', () => {
  it('returns the LaneTurn even when a thinking block comes first', async () => {
    const { provider } = setup([() => ok(laneReply())])
    await expect(provider.chatTurn(context)).resolves.toEqual(laneTurn)
  })

  it('sends the documented request shape', async () => {
    const { provider, fetchMock } = setup([() => ok(laneReply())])
    await provider.chatTurn(context)
    const body = bodyOf(fetchMock)
    expect(body.model).toBe('claude-haiku-5-5')
    expect(body.system).toHaveLength(2)
    expect(body.system[0]).toEqual({ type: 'text', text: context.instructions })
    expect(body.system[0]).not.toHaveProperty('cache_control')
    expect(body.system[1]).toEqual({
      type: 'text',
      text: context.profile,
      cache_control: { type: 'ephemeral' },
    })
    expect(body).toHaveProperty('cache_control', { type: 'ephemeral' })
    expect(body.output_config.effort).toBe('low')
    expect(body.output_config.format).toEqual({
      type: 'json_schema',
      schema: LANE_TURN_JSON_SCHEMA,
    })
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'thinking', 'tools']) {
      expect(body).not.toHaveProperty(forbidden)
    }
    expect(body.messages[0].role).toBe('user')
    expect(body.messages[body.messages.length - 1].role).toBe('user')
  })

  it('uses the configured lane model', async () => {
    const { provider, fetchMock } = setup([() => ok(laneReply())], { laneModel: 'claude-sonnet-5-5' })
    await provider.chatTurn(context)
    expect(bodyOf(fetchMock).model).toBe('claude-sonnet-5-5')
  })

  it('keeps the cached prefix stable between turns', async () => {
    const { provider, fetchMock } = setup([() => ok(laneReply())])
    const t1 = { role: 'person' as const, text: 'Hello' }
    const t2 = { role: 'person' as const, text: 'The cab smelled like coffee' }
    await provider.chatTurn({ ...context, turns: [t1] })
    await provider.chatTurn({
      ...context,
      turns: [t1, { role: 'lane', turn: laneTurn }, t2],
    })
    const first = bodyOf(fetchMock, 0)
    const second = bodyOf(fetchMock, 1)
    expect(JSON.stringify(second.system)).toBe(JSON.stringify(first.system))
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages)
    expect(second.messages.length).toBeGreaterThan(first.messages.length)
  })

  it('retries once when the first reply is not JSON', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('not json')), () => ok(laneReply())])
    await expect(provider.chatTurn(context)).resolves.toEqual(laneTurn)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('retries once when the first reply was cut off', async () => {
    const truncated = JSON.stringify(laneTurn).slice(0, 40)
    const { provider, fetchMock } = setup([
      () => ok(reply(truncated, 'max_tokens')),
      () => ok(laneReply()),
    ])
    await expect(provider.chatTurn(context)).resolves.toEqual(laneTurn)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('fails with bad-reply after two unusable replies', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('nope'))])
    const error = await rejection(provider.chatTurn(context))
    expect(error.kind).toBe('bad-reply')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an empty message', { ...laneTurn, message: '' }],
    ['an unknown track', { ...laneTurn, track: 'quiz' }],
  ])('treats %s as a schema failure and retries once', async (_name, bad) => {
    const { provider, fetchMock } = setup([() => ok(laneReply(bad)), () => ok(laneReply())])
    await expect(provider.chatTurn(context)).resolves.toEqual(laneTurn)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry a refusal', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('', 'refusal'))])
    const error = await rejection(provider.chatTurn(context))
    expect(error.kind).toBe('refused')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects with bad-key on a 401 and never leaks the key', async () => {
    const { provider } = setup([() => fail(401, 'authentication_error', 'invalid x-api-key')])
    const error = await rejection(provider.chatTurn(context))
    expect(error.kind).toBe('bad-key')
    expect(error.message).not.toContain(KEY)
    expect(error.detail ?? '').not.toContain(KEY)
  })

  it('rejects with no-key and never calls fetch when the key is empty', async () => {
    const { provider, fetchMock } = setup([() => ok(laneReply())], { apiKey: '   ' })
    const error = await rejection(provider.chatTurn(context))
    expect(error.kind).toBe('no-key')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports usage once per call, twice on a schema retry', async () => {
    const single = setup([() => ok(laneReply())])
    await single.provider.chatTurn(context)
    expect(single.events).toHaveLength(1)
    expect(single.events[0]).toMatchObject({
      kind: 'chat',
      model: 'claude-haiku-5-5',
      inputTokens: 12,
      outputTokens: 40,
      cacheReadTokens: 900,
      cacheCreationTokens: 0,
    })
    expect(typeof single.events[0].costUsd).toBe('number')

    const retried = setup([() => ok(reply('bad')), () => ok(laneReply())])
    await retried.provider.chatTurn(context)
    expect(retried.events).toHaveLength(2)
  })
})

describe('DirectBrowserProvider.summarizeVisit', () => {
  const request = { instructions: 'Write a summary.', visitText: 'Walt talked about his truck.' }

  it('returns a stored-shape summary from the default summary model', async () => {
    const { provider, fetchMock, events } = setup([
      () => ok(reply(JSON.stringify(summaryJson), 'end_turn', 'claude-sonnet-5-5')),
    ])
    const summary = await provider.summarizeVisit(request)
    const body = bodyOf(fetchMock)
    expect(body.model).toBe('claude-sonnet-5-5')
    expect(body.output_config.effort).toBe('medium')
    expect(body.output_config.format).toEqual({
      type: 'json_schema',
      schema: VISIT_SUMMARY_JSON_SCHEMA,
    })
    expect(JSON.stringify(body.messages)).toContain(request.visitText)
    expect(summary.generatedBy).toBe('ai')
    expect(summary.highlights).toEqual(['One', 'Two', 'Three'])
    expect(summary.srtProgress).toBeUndefined()
    expect(summary.suggestedNextPrompt).toBeUndefined()
    expect(events).toHaveLength(1)
    expect(events[0].kind).toBe('summary')
  })

  it('rejects with bad-reply after two unusable replies', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('{"overview":""}'))])
    const error = await rejection(provider.summarizeVisit(request))
    expect(error.kind).toBe('bad-reply')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('DirectBrowserProvider.testKey', () => {
  it('says ok when the service answers', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('OK'))])
    const result = await provider.testKey()
    expect(result.ok).toBe(true)
    const body = bodyOf(fetchMock)
    expect(body.max_tokens).toBeLessThanOrEqual(32)
    expect(body.output_config.format).toBeUndefined()
  })

  it('gives a plain message for a bad key', async () => {
    const { provider } = setup([() => fail(401, 'authentication_error', 'invalid x-api-key')])
    const result = await provider.testKey()
    expect(result.ok).toBe(false)
    expect(result.message.length).toBeGreaterThan(0)
    expect(result.message).not.toContain('401')
    expect(result.message).not.toContain(KEY)
  })

  it('fails without calling fetch when the key is empty', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('OK'))], { apiKey: '' })
    const result = await provider.testKey()
    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails calmly when offline', async () => {
    const { provider, fetchMock } = setup([() => ok(reply('OK'))], { isOnline: () => false })
    const result = await provider.testKey()
    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never throws, even on a network failure', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch')
    })
    const provider = new DirectBrowserProvider({
      apiKey: KEY,
      onUsage: () => {},
      deps: { fetch: fetchMock, sleep: async () => {}, random: () => 0.5, isOnline: () => true },
    })
    await expect(provider.testKey()).resolves.toMatchObject({ ok: false })
  })
})

describe('serialization used by the cache test', () => {
  it('writes a lane turn the same way every time', () => {
    expect(serializeLaneTurn(laneTurn)).toBe(serializeLaneTurn({ ...laneTurn }))
  })
})

describe('DirectBrowserProvider: the person is waiting', () => {
  it('retries a chat turn only once before giving up', async () => {
    const { provider, fetchMock } = setup([() => fail(529, 'overloaded_error', 'busy')])
    await expect(provider.chatTurn(context)).rejects.toMatchObject({ kind: 'overloaded' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
