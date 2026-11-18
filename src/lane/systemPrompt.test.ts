// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CARETAKER, T, makeWalt } from './fixtures/fakeProvider'
import type { Directive } from './directives'
import {
  LANE_PROMPT_VERSION,
  MAX_PRIOR_SUMMARIES,
  buildLaneInstructions,
  buildProfileBlock,
  directiveNote,
  type PriorVisitNote,
} from './systemPrompt'

function visitNote(day: string, highlight: string): PriorVisitNote {
  return {
    day,
    summary: {
      highlights: [highlight],
      topicsThatSparkedJoy: ['the Peterbilt'],
      topicsToRevisit: ['Sunday dances'],
      suggestedNextPrompt: 'Ask about the long drives west.',
    },
  }
}

describe('buildLaneInstructions', () => {
  it('matches the reviewed prompt text and version', () => {
    expect(buildLaneInstructions()).toMatchSnapshot()
    expect(LANE_PROMPT_VERSION).toMatchSnapshot()
  })

  it.each([
    'You are Lane',
    'You are an AI',
    'never claim',
    'Never test memory',
    'Do you remember',
    'Topics to avoid',
    'People who have died',
    'as if for the first time',
    'Distress',
    'Never give medical advice',
    'app_note',
    "I'd like to stop",
    'Why:',
  ])('contains "%s"', (phrase) => {
    expect(buildLaneInstructions().toLowerCase()).toContain(phrase.toLowerCase())
  })

  it('is the same text every time (cacheable)', () => {
    expect(buildLaneInstructions()).toBe(buildLaneInstructions())
  })
})

describe('buildProfileBlock', () => {
  const prior = [visitNote('2026-11-10', 'Walt talked about his first truck.'), visitNote('2026-11-03', 'A quiet visit with music.')]

  it('matches the reviewed block for Walt', () => {
    expect(
      buildProfileBlock({ profile: makeWalt(), caretakerName: CARETAKER.name, priorVisits: prior })
    ).toMatchSnapshot()
  })

  it('carries what Lane needs to know', () => {
    const block = buildProfileBlock({ profile: makeWalt(), caretakerName: CARETAKER.name, priorVisits: prior })
    for (const text of [
      'Walt',
      'Amarillo',
      'Ruth',
      'Has died',
      'Not known',
      'Say she loved him and invite a story about the dances.',
      'the war',
      'Caretaker nearby: June',
      '2026-11-10',
    ]) {
      expect(block).toContain(text)
    }
  })

  it('does not know the caretaker name when none is given', () => {
    const block = buildProfileBlock({ profile: makeWalt() })
    expect(block).toContain('A caretaker is nearby. You do not know their name.')
    expect(block).not.toContain('undefined')
  })

  it('removes angle brackets from caretaker text', () => {
    const profile = makeWalt({
      lifeStory: [
        { id: 'l9', section: 'work', text: 'He drove <b>x</b> trucks.', createdAt: T, updatedAt: T },
      ],
    })
    const block = buildProfileBlock({ profile })
    expect(block).not.toMatch(/[<>]/)
    expect(block).toContain('trucks')
  })

  it('uses at most five earlier visits', () => {
    const many = Array.from({ length: 7 }, (_, i) => visitNote(`2026-10-${String(20 - i).padStart(2, '0')}`, `Note ${i}.`))
    const block = buildProfileBlock({ profile: makeWalt(), priorVisits: many })
    expect(block.match(/^- \d{4}-\d{2}-\d{2}:/gm)).toHaveLength(MAX_PRIOR_SUMMARIES)
    expect(block).toContain('2026-10-20')
    expect(block).not.toContain('2026-10-14')
  })

  it('leaves out the earlier-visits section when there are none', () => {
    expect(buildProfileBlock({ profile: makeWalt() })).not.toContain('Earlier visits')
  })
})

describe('directiveNote', () => {
  const context = { preferredName: 'Walt', caretakerName: 'June' }
  const directives: Directive[] = [
    { kind: 'mood', mood: 'happy' },
    { kind: 'mood', mood: null },
    { kind: 'memories', gentle: true },
    { kind: 'memories', gentle: false },
    { kind: 'comfort', category: 'home' },
    { kind: 'comfort' },
    { kind: 'srt-model', targetId: 't1', answer: 'Jamie', afterMiss: false },
    { kind: 'srt-model', targetId: 't1', answer: 'Jamie', afterMiss: true },
    { kind: 'srt-cue', targetId: 't1', cue: 'Who is your helper today?', answer: 'Jamie', firstOfVisit: true },
    { kind: 'srt-affirm', targetId: 't1', answer: 'Jamie' },
    { kind: 'wind-down', reason: 'time' },
    { kind: 'goodbye' },
    { kind: 'resume' },
  ]

  it('returns a string for every kind of directive', () => {
    for (const directive of directives) {
      expect(typeof directiveNote(directive, context)).toBe('string')
      expect(directiveNote(directive, { preferredName: 'Walt' })).not.toContain('undefined')
    }
  })

  it('needs no note for ordinary chat', () => {
    expect(directiveNote({ kind: 'memories', gentle: false }, context)).toBe('')
    expect(directiveNote({ kind: 'memories', gentle: true }, context)).not.toBe('')
  })

  it('gives the cue and the exact three replies for a practice question', () => {
    const note = directiveNote(directives[8], context)
    expect(note).toContain('Who is your helper today?')
    expect(note).toContain('"I\'m not sure", "Can you tell me?", "I\'d like to stop"')
  })

  it('names the caretaker when comforting, with a plain fallback', () => {
    expect(directiveNote({ kind: 'comfort', category: 'fear' }, context)).toContain('June')
    expect(directiveNote({ kind: 'comfort' }, { preferredName: 'Walt' })).toContain('their caretaker')
  })

  it('mentions the mood word', () => {
    expect(directiveNote({ kind: 'mood', mood: 'tired' }, context)).toContain('tired')
    expect(directiveNote({ kind: 'mood', mood: 'happy' }, context)).toContain('happy')
  })

  it('says the answer plainly after a miss, without "no" or "wrong" as an instruction to say', () => {
    const note = directiveNote(directives[7], context)
    expect(note).toContain('Jamie')
    expect(note).toContain('Do not say "no" or "wrong"')
  })
})
