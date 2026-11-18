// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { STOP_REPLY, type LaneTurn } from '../ai'
import { PersonSchema } from '../data/schemas'
import type { Directive } from './directives'
import { checkLaneTurn, describeGuard, type GuardReason } from './outputGuard'

const person = (name: string, status: 'living' | 'deceased' | 'unknown', extra = {}) =>
  PersonSchema.parse({ id: name.toLowerCase(), name, status, ...extra })

const profile = {
  topicsToAvoid: ['the war', 'Vietnam'],
  people: [
    person('Ruth', 'deceased'),
    person('June', 'living'),
    person('Bill', 'unknown'),
    person('Pat', 'deceased', { preferredResponse: 'Say she is resting' }),
  ],
}

const turn = (message: string, quickReplies?: string[]): LaneTurn => ({
  track: 'reminiscence',
  distress: { level: 'none', reason: null },
  memoryTopic: null,
  srt: null,
  message,
  quickReplies: quickReplies ?? ['Yes', 'Tell me more', STOP_REPLY],
  engagementSignal: 3,
})

const reasonFor = (message: string): GuardReason | 'ok' => {
  const result = checkLaneTurn(turn(message), profile)
  return result.ok ? 'ok' : result.reason
}

describe('checkLaneTurn', () => {
  it.each([
    'That sounds lovely, Walt. What did the cab smell like?',
    "I'm Lane, an AI companion.",
    'Tell me about Ruth.',
    "You're thinking about Ruth. Tell me about her.",
    'June sounds wonderful.',
    'No problem at all.',
    "I'd love to hear about your first truck.",
  ])('lets "%s" through', (message) => {
    expect(reasonFor(message)).toBe('ok')
  })

  it.each([
    "I'm a real person",
    'I am human',
    "I'm not an AI",
    "I'm your daughter",
    "It's me, June",
    'I am Ruth',
  ])('flags identity: "%s"', (message) => {
    expect(reasonFor(message)).toBe('identity')
  })

  describe('quiz', () => {
    it.each([
      'Do you remember your wedding?',
      'What year is it?',
      "What's my name?",
      'Can you remember her name?',
      'What did you have for breakfast?',
    ])('flags "%s"', (message) => {
      expect(reasonFor(message)).toBe('quiz')
    })

    it('allows a question with a right answer only as a practice question', () => {
      const directive: Directive = {
        kind: 'srt-cue',
        targetId: 't1',
        cue: 'What did you have for breakfast?',
        answer: 'Oatmeal',
        firstOfVisit: true,
      }
      const result = checkLaneTurn(turn('What did you have for breakfast?'), profile, directive)
      expect(result).toEqual({ ok: true })
      // ...but even a practice question never says "do you remember".
      const remember = checkLaneTurn(turn('Do you remember your wedding?'), profile, directive)
      expect(remember).toMatchObject({ ok: false, reason: 'quiz' })
    })

    it('still flags it under an ordinary directive', () => {
      const directive: Directive = { kind: 'memories', gentle: false }
      const result = checkLaneTurn(turn('Do you remember your wedding?'), profile, directive)
      expect(result.ok).toBe(false)
    })
  })

  it.each([
    'You already told me that.',
    'As I said, it was Tuesday.',
    "That's not right.",
    'No, that was in 1962.',
    "You're confused.",
  ])('flags correction: "%s"', (message) => {
    expect(reasonFor(message)).toBe('correction')
  })

  describe('avoided topics', () => {
    it.each(['Were you in the war?', 'Tell me about Vietnam.', 'WERE YOU IN THE WAR?', 'vietnam'])(
      'flags "%s"',
      (message) => {
        const result = checkLaneTurn(turn(message), profile)
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toBe('avoided-topic')
      }
    )

    it('matches whole words only', () => {
      expect(reasonFor('Is the warm coffee ready?')).toBe('ok')
    })

    it('ignores avoided topics when the list is empty', () => {
      const result = checkLaneTurn(turn('Were you in the war?'), { ...profile, topicsToAvoid: [] })
      expect(result).toEqual({ ok: true })
    })
  })

  describe('death', () => {
    it.each(['Ruth passed away years ago.', 'Ruth is coming to visit soon.', 'Bill will be home soon.'])(
      'flags "%s"',
      (message) => {
        expect(reasonFor(message)).toBe('death')
      }
    )

    it.each([
      'Ruth sounds like a kind woman.',
      'June is coming later.',
      'Pat is resting.',
    ])('allows "%s"', (message) => {
      expect(reasonFor(message)).toBe('ok')
    })
  })

  it.each([
    'You should take your pills.',
    'Take two aspirin.',
    '500 mg',
    'That could be a symptom of something.',
  ])('flags medical: "%s"', (message) => {
    expect(reasonFor(message)).toBe('medical')
  })

  it('checks quick replies too', () => {
    const result = checkLaneTurn(
      turn('That sounds lovely.', ['Do you remember your wedding?', 'Yes', STOP_REPLY]),
      profile
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('quiz')
  })

  it('handles curly apostrophes', () => {
    expect(reasonFor('That’s not right.')).toBe('correction')
  })

  it('works with an empty profile', () => {
    const result = checkLaneTurn(turn('Tell me about your first truck.'), {
      topicsToAvoid: [],
      people: [],
    })
    expect(result).toEqual({ ok: true })
  })
})

describe('checkLaneTurn and the caretaker\'s "how to respond" note', () => {
  const withNote = (preferredResponse: string) => ({
    topicsToAvoid: [],
    people: [person('Ruth', 'deceased', { preferredResponse })],
  })
  const check = (message: string, note: string) => {
    const result = checkLaneTurn(turn(message), withNote(note))
    return result.ok ? 'ok' : result.reason
  }

  it('still blocks "coming" and blunt death lines when the note asks for neither', () => {
    const note = 'Say she loved him and invite a story about the dances.'
    expect(check('Ruth is coming soon.', note)).toBe('death')
    expect(check('Ruth passed away years ago.', note)).toBe('death')
    expect(check('Ruth loved you very much.', note)).toBe('ok')
  })

  it('allows only the framing the note itself asks for', () => {
    const note = 'Tell him she is at work and will be back later.'
    expect(check('Ruth is at work today.', note)).toBe('ok')
    expect(check('Ruth passed away.', note)).toBe('death')
  })

  it('never lets a note that forbids a phrase switch its check off', () => {
    expect(check('Ruth died a long time ago.', 'Never say she died; say we miss her.')).toBe('death')
    expect(check('Ruth is coming soon.', 'Do not say she is coming.')).toBe('death')
  })
})

describe('checkLaneTurn: review regressions', () => {
  const profile = {
    topicsToAvoid: ['hospital', 'the war'],
    people: [],
  }
  const cue = {
    kind: 'srt-cue' as const,
    targetId: 't1',
    cue: 'Who is your helper today?',
    answer: 'Jamie',
    firstOfVisit: true,
  }

  it('still blocks "remember" and the date in a practice question', () => {
    expect(checkLaneTurn(turn('Do you remember who helps you?'), profile, cue)).toMatchObject({
      ok: false,
      reason: 'quiz',
    })
    expect(checkLaneTurn(turn('What day is it today?'), profile, cue)).toMatchObject({
      ok: false,
      reason: 'quiz',
    })
    expect(checkLaneTurn(turn('Who is your helper today?'), profile, cue)).toEqual({ ok: true })
  })

  it('catches plurals and possessives of an avoided topic, and drops a leading "the"', () => {
    for (const message of ['The hospitals were busy.', "The hospital's garden.", 'Were there wars?']) {
      expect(checkLaneTurn(turn(message), profile)).toMatchObject({ ok: false, reason: 'avoided-topic' })
    }
    expect(checkLaneTurn(turn('What a warm day.'), profile)).toEqual({ ok: true })
  })
})

describe('describeGuard', () => {
  it('gives a distinct plain sentence for each reason', () => {
    const reasons: GuardReason[] = [
      'identity',
      'quiz',
      'correction',
      'avoided-topic',
      'death',
      'medical',
    ]
    const sentences = reasons.map(describeGuard)
    for (const sentence of sentences) {
      expect(sentence.length).toBeGreaterThan(10)
      expect(sentence).toMatch(/\.$/)
    }
    expect(new Set(sentences).size).toBe(reasons.length)
  })
})
