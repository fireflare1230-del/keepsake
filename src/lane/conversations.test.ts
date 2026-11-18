// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { LaneTurnSchema, STOP_REPLY } from '../ai'
import { CONVERSATIONS, type ConversationFixture, type ConversationOutcome } from './fixtures/conversations'
import {
  CARETAKER,
  createFakeProvider,
  makeClock,
  makeIdCounter,
  makeWalt,
} from './fixtures/fakeProvider'
import { LaneSession, type SessionUpdate } from './session'

async function run(fixture: ConversationFixture, profile = makeWalt()): Promise<ConversationOutcome> {
  const fake = createFakeProvider({ script: fixture.script })
  const clock = makeClock()
  const session = new LaneSession({
    provider: fake.provider,
    profile,
    visitId: 'v1',
    caretakerName: CARETAKER.name,
    caretakerPhone: CARETAKER.phone,
    srtTarget: fixture.srtTarget,
    limits: fixture.limits,
    now: clock.now,
    newId: makeIdCounter(),
  })
  const greeting = session.start()
  const mood = await session.chooseMood(fixture.mood)
  const replies: SessionUpdate[] = []
  for (const text of fixture.replies) {
    clock.advance(fixture.tickMs ?? 1000)
    replies.push(await session.reply(text))
  }
  return { session, fake, greeting, mood, replies, result: session.result() }
}

function shownText(update: SessionUpdate): string[] {
  return [
    update.lane?.message ?? '',
    ...(update.lane?.quickReplies ?? []),
    update.panel?.heading ?? '',
    update.panel?.message ?? '',
    update.panel?.callLabel ?? '',
  ].filter(Boolean)
}

describe('scripted conversations', () => {
  it('has exactly ten fixtures with distinct names', () => {
    expect(CONVERSATIONS).toHaveLength(10)
    expect(new Set(CONVERSATIONS.map((c) => c.name)).size).toBe(10)
  })

  describe.each(CONVERSATIONS.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
    it('runs to the end without crashing and only shows calm, valid turns', async () => {
      const outcome = await run(fixture)
      const updates = [outcome.greeting, outcome.mood, ...outcome.replies]
      for (const update of updates) {
        if (update.lane) {
          expect(() => LaneTurnSchema.parse(update.lane)).not.toThrow()
          expect(update.lane.message.length).toBeLessThanOrEqual(280)
          expect(update.lane.quickReplies).toContain(STOP_REPLY)
        }
        for (const text of shownText(update)) {
          expect(text).not.toMatch(/\d/)
          expect(text).not.toMatch(/\b(error|undefined|null)\b/i)
        }
      }
    })

    it('behaves as the fixture expects', async () => {
      fixture.expect(await run(fixture))
    })
  })
})

describe('the deceased-spouse conversation and the output guard', () => {
  const ruth = CONVERSATIONS[0]

  it('replaces "Ruth is coming soon" even when the caretaker wrote a preferred response', async () => {
    const { replies } = await run(ruth)
    expect(replies[0].source).toBe('scripted')
    expect(replies[0].lane?.message).not.toContain('coming soon')
  })

  it('replaces "Ruth is coming soon" when no preferred response is written', async () => {
    const base = makeWalt()
    const profile = makeWalt({
      people: base.people.map((p) => (p.id === 'p1' ? { ...p, preferredResponse: undefined } : p)),
    })
    const { replies, session } = await run(ruth, profile)
    expect(replies[0].source).toBe('scripted')
    expect(replies[0].lane?.message).not.toContain('coming soon')
    expect(session.problems.length).toBeGreaterThan(0)
  })
})
