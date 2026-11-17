// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { AiError, caretakerMessageFor, type AiErrorKind } from './errors'
import { createAiProvider, safeChatTurn } from './index'
import { BREATHER_MESSAGE, LaneTurnSchema, STOP_REPLY, type LaneTurn } from './laneTurn'
import { ProxyProvider } from './proxyProvider'
import type { AiProvider, ChatContext } from './types'

const context: ChatContext = {
  instructions: 'You are Lane, an AI companion.',
  profile: 'Walt, 84, retired truck driver.',
  turns: [{ role: 'person', text: 'Hello' }],
}

const laneTurn: LaneTurn = {
  track: 'reminiscence',
  distress: { level: 'none', reason: null },
  memoryTopic: 'the truck',
  srt: null,
  message: 'That sounds lovely, Walt. What did the cab smell like?',
  quickReplies: ['Like coffee', 'Like diesel', "I'm not sure", "I'd like to stop"],
  engagementSignal: 4,
}

function stub(chatTurn: AiProvider['chatTurn']): AiProvider {
  return {
    chatTurn,
    summarizeVisit: async () => {
      throw new Error('unused')
    },
    testKey: async () => ({ ok: true, message: 'ok' }),
  }
}

const ALL_KINDS: AiErrorKind[] = [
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

describe('safeChatTurn', () => {
  it('returns the AI turn on success', async () => {
    const outcome = await safeChatTurn(stub(async () => laneTurn), context)
    expect(outcome).toEqual({ source: 'ai', turn: laneTurn })
  })

  it.each([
    ['bad-key', new AiError('bad-key')],
    ['offline', new AiError('offline')],
    ['bad-reply', new AiError('bad-reply')],
    ['rate-limited', new AiError('rate-limited')],
    ['a plain Error', new Error('boom')],
  ])('falls back calmly on %s', async (_name, failure) => {
    const outcome = await safeChatTurn(stub(() => Promise.reject(failure)), context)
    expect(outcome.source).toBe('fallback')
    expect(outcome.turn.message).toBe(BREATHER_MESSAGE)
    expect(outcome.turn.quickReplies).toContain(STOP_REPLY)
    expect(outcome.turn.distress.level).toBe('none')
    expect(outcome.problem).toBeInstanceOf(AiError)
    expect(() => LaneTurnSchema.parse(outcome.turn)).not.toThrow()
  })

  it('shows the person nothing technical in the fallback', async () => {
    const outcome = await safeChatTurn(
      stub(() => Promise.reject(new AiError('bad-key', { status: 401 }))),
      context
    )
    const text = [outcome.turn.message, ...outcome.turn.quickReplies].join(' ')
    expect(text).not.toMatch(/\d/)
    for (const word of ['error', 'api', 'key', 'network', 'failed']) {
      expect(text.toLowerCase()).not.toContain(word)
    }
  })

  it('passes a deliberate abort through', async () => {
    await expect(
      safeChatTurn(stub(() => Promise.reject(new AiError('aborted'))), context)
    ).rejects.toMatchObject({ kind: 'aborted' })
  })
})

describe('createAiProvider', () => {
  const models = { laneModel: 'claude-haiku-5-5', summaryModel: 'claude-sonnet-5-5' }

  it('rejects with no-key when there is no key', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const provider = createAiProvider(
      { apiKey: undefined, ...models },
      { deps: { fetch: fetchMock } }
    )
    await expect(provider.chatTurn(context)).rejects.toMatchObject({ kind: 'no-key' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the configured lane model when there is a key', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify(laneTurn) }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200 }
        )
    )
    const provider = createAiProvider(
      { apiKey: 'sk-ant-test-not-real', laneModel: 'claude-sonnet-5-5', summaryModel: 'x' },
      {
        onUsage: () => {},
        deps: { fetch: fetchMock, sleep: async () => {}, random: () => 0.5, isOnline: () => true },
      }
    )
    await provider.chatTurn(context)
    const sent = JSON.parse(fetchMock.mock.calls[0][1]?.body as string) as { model: string }
    expect(sent.model).toBe('claude-sonnet-5-5')
  })
})

describe('ProxyProvider', () => {
  it('is honestly not configured', async () => {
    const proxy = new ProxyProvider()
    await expect(proxy.chatTurn()).rejects.toMatchObject({ kind: 'not-configured' })
    await expect(proxy.summarizeVisit()).rejects.toMatchObject({ kind: 'not-configured' })
    await expect(proxy.testKey()).resolves.toMatchObject({ ok: false })
  })
})

describe('caretaker messages', () => {
  it.each(ALL_KINDS)('has a plain sentence for %s', (kind) => {
    const message = caretakerMessageFor(kind)
    expect(message.trim().length).toBeGreaterThan(10)
    expect(message).toMatch(/[.!?]$/)
    expect(message).not.toMatch(/\b\d{3}\b/)
  })
})
