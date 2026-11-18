// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { LaneTurnSchema, STOP_REPLY, BREATHER_MESSAGE } from '../ai'
import type { Directive } from './directives'
import { greetingTurn, scriptedTurn, timeGreeting } from './scripts'

const context = { preferredName: 'Walt', caretakerName: 'June' }

const DIRECTIVES: Directive[] = [
  { kind: 'mood', mood: 'happy' },
  { kind: 'mood', mood: null },
  { kind: 'memories', gentle: false },
  { kind: 'memories', gentle: true },
  { kind: 'comfort', category: 'home' },
  { kind: 'comfort' },
  { kind: 'srt-model', targetId: 't1', answer: "My helper's name is Jamie", afterMiss: false },
  { kind: 'srt-model', targetId: 't1', answer: 'Jamie', afterMiss: true },
  { kind: 'srt-cue', targetId: 't1', cue: 'Who is your helper today', answer: 'Jamie', firstOfVisit: true },
  { kind: 'srt-affirm', targetId: 't1', answer: 'Jamie' },
  { kind: 'wind-down', reason: 'time' },
  { kind: 'goodbye' },
  { kind: 'resume' },
]

describe('greetingTurn', () => {
  it.each([
    [8, 'Good morning'],
    [14, 'Good afternoon'],
    [20, 'Good evening'],
  ])('at hour %i says "%s", the name, and that Lane is an AI', (hour, words) => {
    const turn = greetingTurn(context, hour)
    expect(turn.message).toContain(words)
    expect(turn.message).toContain('Walt')
    expect(turn.message).toContain('AI')
    expect(() => LaneTurnSchema.parse(turn)).not.toThrow()
  })

  it('changes greeting at noon and at five', () => {
    expect(timeGreeting(11)).toBe('Good morning')
    expect(timeGreeting(12)).toBe('Good afternoon')
    expect(timeGreeting(16)).toBe('Good afternoon')
    expect(timeGreeting(17)).toBe('Good evening')
  })

  it('still reads well with no name', () => {
    const turn = greetingTurn({ preferredName: '  ' }, 9)
    expect(turn.message).toMatch(/^Good morning\. /)
    expect(turn.message).toContain('AI')
  })
})

describe('scriptedTurn', () => {
  it.each(DIRECTIVES.map((d) => [JSON.stringify(d), d] as const))('is a safe, valid turn for %s', (_label, directive) => {
    for (const ctx of [context, { preferredName: 'Walt' }]) {
      const turn = scriptedTurn(directive, ctx)
      expect(() => LaneTurnSchema.parse(turn)).not.toThrow()
      expect(turn.quickReplies[turn.quickReplies.length - 1]).toBe(STOP_REPLY)
      const spoken = [turn.message, ...turn.quickReplies].join(' ')
      expect(spoken).not.toMatch(/\d/)
      expect(spoken).not.toMatch(/remember|wrong|error|undefined|null/i)
    }
  })

  it('sets the practice fields for practice steps', () => {
    const [model, , , , cue, affirm] = [
      DIRECTIVES[6],
      DIRECTIVES[7],
      DIRECTIVES[2],
      DIRECTIVES[3],
      DIRECTIVES[8],
      DIRECTIVES[9],
    ].map((d) => scriptedTurn(d, context))
    expect(model.track).toBe('srt')
    expect(model.srt).toEqual({ targetId: 't1', phase: 'model', expected: "My helper's name is Jamie" })
    expect(cue.track).toBe('srt')
    expect(cue.srt?.phase).toBe('cue')
    expect(cue.message).toBe('Who is your helper today?')
    expect(affirm.track).toBe('srt')
    expect(affirm.srt?.phase).toBe('recall')
  })

  it('marks goodbye and wind-down as closing', () => {
    expect(scriptedTurn({ kind: 'goodbye' }, context).track).toBe('closing')
    expect(scriptedTurn({ kind: 'wind-down', reason: 'turns' }, context).track).toBe('closing')
  })

  it('keeps ordinary turns as reminiscence with no practice fields', () => {
    for (const directive of [DIRECTIVES[0], DIRECTIVES[2], DIRECTIVES[12]]) {
      const turn = scriptedTurn(directive, context)
      expect(turn.track).toBe('reminiscence')
      expect(turn.srt).toBeNull()
    }
    expect(scriptedTurn({ kind: 'memories', gentle: false }, context).message).toBe(BREATHER_MESSAGE)
  })

  it('comforts with mild distress and names the caretaker when known', () => {
    const named = scriptedTurn({ kind: 'comfort' }, context)
    expect(named.distress.level).toBe('mild')
    expect(named.message).toContain('June')
    const unnamed = scriptedTurn({ kind: 'comfort' }, { preferredName: 'Walt' })
    expect(unnamed.distress.level).toBe('mild')
    expect(unnamed.message).toContain('someone')
    expect(unnamed.message).not.toContain('undefined')
  })

  it('mentions the caretaker in the goodbye only when known', () => {
    expect(scriptedTurn({ kind: 'goodbye' }, context).message).toContain('June is nearby')
    expect(scriptedTurn({ kind: 'goodbye' }, { preferredName: 'Walt' }).message).not.toContain('nearby')
  })
})
