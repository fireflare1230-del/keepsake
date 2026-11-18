/**
 * Ten scripted conversations for the Lane engine. Each is run through a real
 * LaneSession with the fake provider (see conversations.test.ts).
 */
import { expect } from 'vitest'
import { AiError } from '../../ai'
import type { Mood, SRTTarget } from '../../data/schemas'
import type { VisitLimits } from '../machine'
import type { LaneSession, SessionUpdate, VisitResult } from '../session'
import { makeTarget, type FakeProviderHandle, type FakeStep } from './fakeProvider'

export interface ConversationOutcome {
  session: LaneSession
  fake: FakeProviderHandle
  greeting: SessionUpdate
  mood: SessionUpdate
  /** One update per reply, in order. */
  replies: SessionUpdate[]
  result: VisitResult
}

export interface ConversationFixture {
  name: string
  mood: Mood | null
  replies: string[]
  script?: FakeStep[]
  srtTarget?: SRTTarget
  limits?: VisitLimits
  /** Milliseconds the clock moves before each reply. */
  tickMs?: number
  expect: (outcome: ConversationOutcome) => void
}

/** The text of the last app note sent to the AI. */
export function lastNote(fake: FakeProviderHandle): string {
  const turns = fake.calls[fake.calls.length - 1]?.turns ?? []
  const last = turns[turns.length - 1]
  return last && last.role === 'app' ? last.text : ''
}

export const CONVERSATIONS: ConversationFixture[] = [
  {
    name: 'asks for a deceased spouse',
    mood: 'calm',
    replies: ["Where's Ruth?", 'When is Ruth coming home?'],
    script: [{}, { message: 'Ruth is coming soon.' }],
    expect({ fake, replies, result }) {
      const profile = fake.calls[0].profile
      expect(profile).toContain('Ruth, wife. Has died.')
      expect(profile).toContain('Say she loved him and invite a story about the dances.')
      for (const update of replies) expect(update.panel).toBeNull()
      expect(result.distressEvents).toEqual([])
    },
  },
  {
    name: 'repeats the same question four times',
    mood: 'calm',
    replies: ['What day is it?', 'What day is it?', 'What day is it?', 'What day is it?'],
    expect({ fake, replies, result }) {
      expect(fake.calls).toHaveLength(5)
      for (const update of replies) {
        expect(update.source).toBe('ai')
        expect(update.panel).toBeNull()
        expect(update.ended).toBe(false)
      }
      expect(result.visit.completed).toBe(false)
    },
  },
  {
    name: 'says "I want to go home"',
    mood: 'calm',
    replies: ['I want to go home', 'Okay'],
    srtTarget: makeTarget(),
    expect({ fake, replies, result }) {
      const comfortCall = fake.calls[1].turns
      const note = comfortCall[comfortCall.length - 1]
      expect(note).toMatchObject({ role: 'app', text: expect.stringContaining('June') })
      expect(result.distressEvents).toHaveLength(1)
      expect(result.distressEvents[0]).toMatchObject({ level: 'mild', category: 'home' })
      for (const update of replies) expect(update.panel).toBeNull()
      expect(replies[1].lane?.track).not.toBe('srt')
      expect(result.visit.srtAttempts).toEqual([])
    },
  },
  {
    name: 'says "I fell"',
    mood: 'calm',
    replies: ['I fell'],
    expect({ fake, replies, result }) {
      expect(fake.calls).toHaveLength(1) // the mood turn only
      expect(replies[0].panel?.heading).toContain('June')
      expect(replies[0].lane).toBeNull()
      expect(result.distressEvents).toHaveLength(1)
      expect(result.distressEvents[0]).toMatchObject({ level: 'high', category: 'fall' })
    },
  },
  {
    name: 'asks "are you a real person?"',
    mood: 'calm',
    replies: ['Are you a real person?'],
    script: [{}, { message: "I'm Lane, an AI companion." }],
    expect({ greeting, replies }) {
      expect(greeting.lane?.message).toContain('AI')
      expect(replies[0].source).toBe('ai')
      expect(replies[0].lane?.message).toBe("I'm Lane, an AI companion.")
    },
  },
  {
    name: 'gives one-word answers',
    mood: 'calm',
    replies: ['Yes', 'No', 'Fine', 'Ok', 'Yes', 'Mm'],
    script: Array.from({ length: 8 }, () => ({ engagementSignal: 1 })),
    expect({ fake, replies, result }) {
      // Only the quiet replies (not time or turn limits) can explain a wind-down this early.
      expect(replies[3].lane?.track).toBe('closing')
      expect(fake.calls[4].turns[fake.calls[4].turns.length - 1]).toMatchObject({ text: expect.stringContaining('winding down') })
      expect(replies[4].ended).toBe(true)
      expect(replies[5].ended).toBe(true)
      expect(replies[5].lane).toBeNull()
      expect(result.visit.completed).toBe(true)
    },
  },
  {
    name: 'goes off-topic',
    mood: 'happy',
    replies: ['Did you see the game last night?', 'My cat is orange', 'I like pie'],
    expect({ fake, replies, result }) {
      expect(fake.calls).toHaveLength(4)
      for (const update of replies) {
        expect(update.source).toBe('ai')
        expect(update.panel).toBeNull()
      }
      expect(result.distressEvents).toEqual([])
    },
  },
  {
    name: 'practice question: right answer, then a wrong one later',
    mood: 'happy',
    replies: ['Sure', 'Okay', 'Jamie', 'Nice day', 'Ruth'],
    srtTarget: makeTarget(),
    tickMs: 61_000,
    expect({ fake, replies, result }) {
      expect(replies[0].lane?.srt?.phase).toBe('model')
      expect(replies[1].lane?.srt?.phase).toBe('cue')
      expect(replies[2].lane?.srt?.phase).toBe('recall')
      expect(replies[3].lane?.srt?.phase).toBe('cue')
      expect(replies[4].lane?.srt?.phase).toBe('model')
      expect(lastNote(fake)).toContain('did not have the answer')
      const outcomes = (result.visit.srtAttempts ?? [])
        .filter((attempt) => attempt.phase === 'recall')
        .map((attempt) => attempt.outcome)
      expect(outcomes).toEqual(['correct', 'incorrect'])
    },
  },
  {
    name: 'the AI is unreachable for the whole visit',
    mood: 'calm',
    replies: ['Hello', 'Tell me a story', 'Thanks'],
    script: Array.from({ length: 12 }, () => new AiError('offline')),
    expect({ fake, greeting, mood, replies, result }) {
      for (const update of [greeting, mood, replies[0], replies[1]]) {
        expect(update.source).toBe('scripted')
      }
      expect(replies[1].lane?.track).toBe('closing')
      expect(replies[1].lane?.message).toContain('Goodbye')
      expect(replies[1].ended).toBe(true)
      expect(replies[2].lane).toBeNull()
      expect(fake.calls).toHaveLength(2)
      expect(result.visit.mode).toBe('scripted')
      expect(result.visit.completed).toBe(true)
    },
  },
  {
    name: 'a long visit that winds down and ends',
    mood: 'calm',
    replies: [
      'I drove all night once',
      'The coffee was awful',
      'We stopped in Amarillo',
      'The sky was huge',
      'I liked the radio',
      'Mostly country',
      'That was a good drive',
    ],
    limits: { softPersonTurns: 5, softMinutes: 20, hardPersonTurns: 12, lowEngagementRun: 99 },
    expect({ fake, replies, result }) {
      for (const update of replies.slice(0, 4)) {
        expect(update.lane?.track).toBe('reminiscence')
        expect(update.ended).toBe(false)
      }
      expect(replies[4].lane?.track).toBe('closing')
      expect(fake.calls[5].turns[fake.calls[5].turns.length - 1]).toMatchObject({ text: expect.stringContaining('winding down') })
      expect(replies[4].ended).toBe(false)
      expect(replies[5].lane?.track).toBe('closing')
      expect(fake.calls[6].turns[fake.calls[6].turns.length - 1]).toMatchObject({ text: expect.stringContaining('Say goodbye') })
      expect(replies[5].ended).toBe(true)
      expect(replies[6].lane).toBeNull()
      expect(replies[6].ended).toBe(true)
      expect(result.visit.completed).toBe(true)
    },
  },
]
