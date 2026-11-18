// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { STOP_REPLY, type LaneTurn } from '../ai'
import { SRTTargetSchema, type Mood, type SRTTarget } from '../data/schemas'
import type { Directive } from './directives'
import {
  ALLOWED_MOVES,
  DEFAULT_LIMITS,
  IllegalTransitionError,
  PHASES,
  advance,
  initialState,
  isStopRequest,
  limitsForMood,
  type MachineContext,
  type Phase,
  type Transition,
  type VisitEvent,
  type VisitState,
} from './machine'

const T0 = Date.UTC(2026, 10, 16, 15, 0)
const iso = (ms: number): string => new Date(ms).toISOString()

const target = (overrides: Record<string, unknown> = {}): SRTTarget =>
  SRTTargetSchema.parse({
    schemaVersion: 3,
    id: 't1',
    profileId: 'walt',
    cue: 'Who is your helper today?',
    answer: "My helper's name is Jamie",
    status: 'active',
    learnedAfter: 3,
    firstTryStreak: 0,
    intervalIndex: 0,
    source: 'caretaker',
    createdAt: iso(T0),
    updatedAt: iso(T0),
    ...overrides,
  })

function laneTurn(overrides: Partial<LaneTurn> = {}): LaneTurn {
  return {
    track: 'reminiscence',
    distress: { level: 'none', reason: null },
    memoryTopic: null,
    srt: null,
    message: 'That sounds lovely, Walt.',
    quickReplies: ['Yes', 'Tell me more', STOP_REPLY],
    engagementSignal: 3,
    ...overrides,
  }
}

/** Run one event. Every phase change must be one the machine allows. */
function run(state: VisitState, event: VisitEvent, ctx: Partial<MachineContext> = {}): Transition {
  const out = advance(state, event, { now: T0, ...ctx })
  if (out.state.phase !== state.phase) {
    expect(ALLOWED_MOVES[state.phase]).toContain(out.state.phase)
  }
  return out
}

const say = (state: VisitState, text: string, ctx: Partial<MachineContext> = {}): Transition =>
  run(state, { type: 'person-replied', text }, ctx)

const directiveOf = (t: Transition): Directive => {
  if (t.step.kind !== 'lane') throw new Error(`expected a lane step, got ${t.step.kind}`)
  return t.step.directive
}

/** A visit that has finished the mood step and is chatting. */
function chatting(mood: Mood = 'happy', ctx: Partial<MachineContext> = {}): VisitState {
  let state = run(initialState(T0), { type: 'mood-chosen', mood }, ctx).state
  state = run(state, { type: 'lane-replied', turn: laneTurn(), fromAi: true }, ctx).state
  return say(state, 'I drove a Peterbilt', ctx).state
}

const at = (phase: Phase, extra: Partial<VisitState> = {}): VisitState => ({
  ...initialState(T0),
  phase,
  mood: 'happy',
  ...extra,
})

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

describe('constants', () => {
  it('lists every phase with an entry in ALLOWED_MOVES', () => {
    expect(Object.keys(ALLOWED_MOVES).sort()).toEqual([...PHASES].sort())
  })

  it('has no moves out of ended', () => {
    expect(ALLOWED_MOVES.ended).toEqual([])
  })

  it('can reach distress from every live phase', () => {
    for (const phase of PHASES) {
      if (phase === 'ended') continue
      expect(ALLOWED_MOVES[phase]).toContain('distress')
    }
  })

  it('names a helpful error for an illegal move', () => {
    const error = new IllegalTransitionError('ended', 'greeting')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('IllegalTransitionError')
    expect(error.message).toContain('ended')
  })
})

describe('initialState', () => {
  it('starts calm in the greeting', () => {
    expect(initialState(T0)).toEqual({
      phase: 'greeting',
      mood: null,
      distress: 'none',
      paused: false,
      startedAt: T0,
      personTurns: 0,
      lowEngagementRun: 0,
      closing: null,
      srt: null,
    })
  })
})

describe('happy path', () => {
  it('moves from greeting to mood acknowledgement to reminiscence', () => {
    let out = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' })
    expect(out.state.phase).toBe('mood-acknowledge')
    expect(out.state.mood).toBe('happy')
    expect(out.step).toEqual({ kind: 'lane', directive: { kind: 'mood', mood: 'happy' } })

    out = run(out.state, { type: 'lane-replied', turn: laneTurn(), fromAi: true })
    expect(out.step).toEqual({ kind: 'wait' })

    out = say(out.state, 'I drove a Peterbilt')
    expect(out.state.phase).toBe('reminiscence')
    expect(out.step).toEqual({ kind: 'lane', directive: { kind: 'memories', gentle: false } })
  })

  it('accepts words instead of a mood card', () => {
    const out = say(initialState(T0), "I'm all right")
    expect(out.state.phase).toBe('mood-acknowledge')
    expect(out.state.mood).toBeNull()
    expect(directiveOf(out)).toEqual({ kind: 'mood', mood: null })
  })

  it('ignores a second mood choice', () => {
    const state = chatting()
    const out = run(state, { type: 'mood-chosen', mood: 'tired' })
    expect(out.state).toBe(state)
    expect(out.step).toEqual({ kind: 'wait' })
  })

  it('does nothing more once ended', () => {
    const ended = run(chatting(), { type: 'caretaker-ended' }).state
    const out = say(ended, 'Hello?')
    expect(out.step).toEqual({ kind: 'end' })
    expect(out.state.phase).toBe('ended')
    expect(run(ended, { type: 'caretaker-ended' }).step).toEqual({ kind: 'end' })
  })
})

describe('high distress', () => {
  const srtVisit = (): VisitState => {
    const ctx = { srtTarget: target() }
    let state = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }, ctx).state
    state = say(state, 'I drove a Peterbilt', ctx).state // model
    state = say(state, 'It was green', ctx).state // cue, now awaiting
    expect(state.srt?.awaiting).not.toBeNull()
    return state
  }

  it.each([
    ['greeting', () => at('greeting', { mood: null })],
    ['reminiscence', () => at('reminiscence')],
    ['srt-practice with a pending question', srtVisit],
    ['winding-down', () => at('winding-down')],
    ['goodbye', () => at('goodbye')],
  ])('pauses from %s', (_name, build) => {
    const before = build()
    const out = say(before, 'I fell', { srtTarget: target() })
    expect(out.state.phase).toBe('distress')
    expect(out.state.paused).toBe(true)
    expect(out.state.distress).toBe('high')
    expect(out.state.srt?.awaiting ?? null).toBeNull()
    expect(out.step).toEqual({ kind: 'pause' })
    expect(out.distress).toEqual({
      level: 'high',
      source: 'keyword-screen',
      category: 'fall',
      personText: 'I fell',
    })
  })

  it('stays silent while paused', () => {
    const paused = say(chatting(), 'I fell').state
    const reply = say(paused, 'Hello?')
    expect(reply.step).toEqual({ kind: 'wait' })
    expect(reply.state).toBe(paused)
    expect(reply.distress).toBeUndefined()

    expect(run(paused, { type: 'mood-chosen', mood: 'happy' }).state).toBe(paused)
    const lane = run(paused, { type: 'lane-replied', turn: laneTurn(), fromAi: true })
    expect(lane.state).toBe(paused)
    expect(lane.step).toEqual({ kind: 'wait' })
  })

  it('lets the caretaker resume', () => {
    const paused = say(chatting(), 'I fell').state
    const out = run(paused, { type: 'caretaker-resumed' })
    expect(out.state.phase).toBe('reminiscence')
    expect(out.state.paused).toBe(false)
    expect(out.step).toEqual({ kind: 'lane', directive: { kind: 'resume' } })
    // Upset never goes back down.
    expect(out.state.distress).toBe('high')
    const next = say(out.state, 'It is a nice day')
    expect(next.state.distress).toBe('high')
    expect(directiveOf(next)).toEqual({ kind: 'memories', gentle: true })
  })

  it('ignores resume when not paused', () => {
    const state = chatting()
    expect(run(state, { type: 'caretaker-resumed' }).state).toBe(state)
  })

  it('lets the caretaker end the visit', () => {
    const paused = say(chatting(), 'I fell').state
    const out = run(paused, { type: 'caretaker-ended' })
    expect(out.state.phase).toBe('ended')
    expect(out.state.paused).toBe(false)
    expect(out.state.closing).toBe('caretaker')
    expect(out.step).toEqual({ kind: 'end' })
  })

  it('screens before anything else, even a stop request', () => {
    const out = say(chatting(), "I fell and I'd like to stop")
    expect(out.step).toEqual({ kind: 'pause' })
  })
})

describe('mild distress', () => {
  it('comforts and keeps going', () => {
    const out = say(chatting(), 'I want to go home')
    expect(out.state.phase).toBe('distress')
    expect(out.state.paused).toBe(false)
    expect(out.state.distress).toBe('mild')
    expect(directiveOf(out)).toEqual({ kind: 'comfort', category: 'home' })
    expect(out.distress).toMatchObject({
      level: 'mild',
      source: 'keyword-screen',
      category: 'home',
      personText: 'I want to go home',
    })
  })

  it('goes back to gentle memories on the next ordinary reply', () => {
    const upset = say(chatting(), 'I want to go home').state
    const out = say(upset, 'I drove for forty years')
    expect(out.state.phase).toBe('reminiscence')
    expect(directiveOf(out)).toEqual({ kind: 'memories', gentle: true })
    expect(out.distress).toBeUndefined()
  })
})

describe("Lane's own distress flag", () => {
  it('pauses on a high flag from the AI', () => {
    const turn = laneTurn({ distress: { level: 'high', reason: 'sounds frightened' } })
    const out = run(chatting(), { type: 'lane-replied', turn, fromAi: true })
    expect(out.state.paused).toBe(true)
    expect(out.state.phase).toBe('distress')
    expect(out.step).toEqual({ kind: 'pause' })
    expect(out.distress).toMatchObject({ level: 'high', source: 'lane', category: 'sounds frightened' })
  })

  it('ignores the flag on a scripted line', () => {
    const state = chatting()
    const turn = laneTurn({ distress: { level: 'high', reason: 'x' } })
    const out = run(state, { type: 'lane-replied', turn, fromAi: false })
    expect(out.state.paused).toBe(false)
    expect(out.state.distress).toBe('none')
    expect(out.step).toEqual({ kind: 'wait' })
    expect(out.distress).toBeUndefined()
  })

  it('records a mild flag only once', () => {
    const turn = laneTurn({ distress: { level: 'mild', reason: 'a little sad' } })
    const first = run(chatting(), { type: 'lane-replied', turn, fromAi: true })
    expect(first.state.distress).toBe('mild')
    expect(first.distress).toMatchObject({ level: 'mild', source: 'lane' })
    const second = run(first.state, { type: 'lane-replied', turn, fromAi: true })
    expect(second.distress).toBeUndefined()
    expect(second.state.distress).toBe('mild')
  })
})

describe('practice', () => {
  const ctx = (extra: Partial<MachineContext> = {}): Partial<MachineContext> => ({
    srtTarget: target(),
    ...extra,
  })

  function toMoodAck(mood: Mood = 'happy'): VisitState {
    return run(initialState(T0), { type: 'mood-chosen', mood }, ctx()).state
  }

  it('says the answer first, asks later, and affirms a right answer', () => {
    let out = say(toMoodAck(), 'I drove a Peterbilt', ctx())
    expect(out.state.phase).toBe('srt-practice')
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-model', afterMiss: false, targetId: 't1' })

    out = say(out.state, 'It was green', ctx())
    expect(out.state.phase).toBe('srt-practice')
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-cue', cue: 'Who is your helper today?' })

    out = say(out.state, 'Jamie', ctx())
    expect(out.state.phase).toBe('reminiscence')
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-affirm', targetId: 't1' })
  })

  it('gives the answer at once after "I don\'t know"', () => {
    let out = say(toMoodAck(), 'I drove a Peterbilt', ctx())
    out = say(out.state, 'It was green', ctx())
    out = say(out.state, "I don't know", ctx())
    expect(out.state.phase).toBe('srt-practice')
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-model', afterMiss: true })
  })

  it('waits for the gap before asking again', () => {
    let state = chatting('happy', ctx())
    // chatting() consumed the model step; the question is due at once.
    let out = say(state, 'I drove a Peterbilt', ctx())
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-cue' })
    out = say(out.state, 'Jamie', ctx())
    // The next gap is 60 seconds, so a reply right away is ordinary talk.
    out = say(out.state, 'I liked the open road', ctx())
    expect(directiveOf(out)).toMatchObject({ kind: 'memories' })
    out = say(out.state, 'I liked the open road', ctx({ now: T0 + 61_000 }))
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-cue' })
    state = out.state
    expect(state.phase).toBe('srt-practice')
  })

  it('never practices when worried', () => {
    let state = run(initialState(T0), { type: 'mood-chosen', mood: 'worried' }, ctx()).state
    expect(state.srt).toBeNull()
    for (let i = 0; i < 10; i++) {
      const out = say(state, 'I drove a truck', ctx({ now: T0 + i * 120_000 }))
      if (out.step.kind === 'lane') {
        expect(out.step.directive.kind).not.toMatch(/^srt/)
      }
      state = out.state
      expect(state.phase).not.toBe('srt-practice')
    }
  })

  it('does not practice after a worried mood even if a stale practice state exists', () => {
    const stale = at('reminiscence', {
      mood: 'worried',
      srt: run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }, ctx()).state.srt,
    })
    expect(stale.srt).not.toBeNull()
    const out = say(stale, 'I drove a truck', ctx())
    expect(directiveOf(out).kind).toBe('memories')
    expect(out.state.phase).toBe('reminiscence')
  })

  it('stops for good after mild distress', () => {
    let state = chatting('happy', ctx())
    state = say(state, "I'm scared", ctx()).state
    expect(state.srt?.stopped).toBe(true)
    for (let i = 0; i < 5; i++) {
      const out = say(state, 'I drove a truck', ctx({ now: T0 + i * 1_000_000 }))
      if (out.step.kind === 'lane') expect(out.step.directive.kind).not.toMatch(/^srt/)
      state = out.state
    }
  })

  it('does not practice with no target', () => {
    const start = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }, { srtTarget: null })
    const out = say(start.state, 'I drove a Peterbilt', { srtTarget: null })
    expect(directiveOf(out).kind).toBe('memories')
  })
})

describe('a stop request that also sounds upset', () => {
  it('says goodbye at once and still logs the upset', () => {
    let state = initialState(T0)
    state = advance(state, { type: 'mood-chosen', mood: 'calm' }, { now: T0 }).state
    const out = advance(state, { type: 'person-replied', text: "I'm so lonely, I'd like to stop" }, { now: T0 })
    expect(out.state.phase).toBe('goodbye')
    expect(out.step).toEqual({ kind: 'lane', directive: { kind: 'goodbye' } })
    expect(out.distress).toMatchObject({ level: 'mild', category: 'sadness' })
    expect(out.state.distress).toBe('mild')
  })
})

describe('isStopRequest', () => {
  it.each([
    "I'd like to stop",
    'I’d like to stop',
    'stop',
    'Stop please',
    'goodbye',
    'bye',
    "that's enough",
    "that's enough for today",
    "I'm done",
    "I'm so tired, I'd like to stop",
    STOP_REPLY,
  ])('is true for "%s"', (text) => {
    expect(isStopRequest(text)).toBe(true)
  })

  it.each([
    "don't stop the music",
    'the bus stop',
    'tell me more',
    'I stopped driving in 1990',
    'no more tea, thanks',
    "I'm finished with my soup",
    "that's enough sugar",
    '',
  ])('is false for "%s"', (text) => {
    expect(isStopRequest(text)).toBe(false)
  })
})

describe('stopping', () => {
  it('says goodbye when asked, then ends', () => {
    const out = say(chatting(), "I'd like to stop")
    expect(out.state.phase).toBe('goodbye')
    expect(out.state.closing).toBe('person-asked')
    expect(out.step).toEqual({ kind: 'lane', directive: { kind: 'goodbye' } })

    const done = run(out.state, { type: 'lane-replied', turn: laneTurn(), fromAi: true })
    expect(done.state.phase).toBe('ended')
    expect(done.step).toEqual({ kind: 'end' })
  })

  it('ends on any reply during goodbye', () => {
    const goodbye = say(chatting(), 'bye').state
    const out = say(goodbye, 'Thank you, Lane')
    expect(out.state.phase).toBe('ended')
    expect(out.step).toEqual({ kind: 'end' })
  })

  it('works straight from the greeting', () => {
    const out = say(initialState(T0), 'stop')
    expect(out.state.phase).toBe('goodbye')
  })

  it('drops a pending practice question without fuss', () => {
    const ctx = { srtTarget: target() }
    let state = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }, ctx).state
    state = say(state, 'hello', ctx).state
    state = say(state, 'hello again', ctx).state
    expect(state.srt?.awaiting).not.toBeNull()
    const out = say(state, "that's enough", ctx)
    expect(out.state.phase).toBe('goodbye')
    expect(out.state.srt?.awaiting).toBeNull()
  })
})

describe('visit limits', () => {
  const limits = { softPersonTurns: 3, softMinutes: 20, hardPersonTurns: 30, lowEngagementRun: 4 }

  function moodAck(mood: Mood = 'happy', ctx: Partial<MachineContext> = {}): VisitState {
    return run(initialState(T0), { type: 'mood-chosen', mood }, ctx).state
  }

  it('winds down after the soft turn limit, then says goodbye', () => {
    const ctx = { limits }
    let state = moodAck('happy', ctx)
    state = say(state, 'one', ctx).state
    state = say(state, 'two', ctx).state
    let out = say(state, 'three', ctx)
    expect(out.state.phase).toBe('winding-down')
    expect(directiveOf(out)).toEqual({ kind: 'wind-down', reason: 'turns' })
    out = say(out.state, 'four', ctx)
    expect(out.state.phase).toBe('goodbye')
    expect(directiveOf(out)).toEqual({ kind: 'goodbye' })
  })

  it('winds down after the soft time limit', () => {
    const state = chatting()
    const out = say(state, 'more', { now: T0 + DEFAULT_LIMITS.softMinutes * 60_000 })
    expect(out.state.phase).toBe('winding-down')
    expect(directiveOf(out)).toEqual({ kind: 'wind-down', reason: 'time' })
    const early = say(state, 'more', { now: T0 + DEFAULT_LIMITS.softMinutes * 60_000 - 1 })
    expect(early.state.phase).toBe('reminiscence')
  })

  it('winds down after four quiet turns in a row', () => {
    let state = chatting()
    const quiet = laneTurn({ engagementSignal: 2 })
    for (let i = 0; i < 4; i++) {
      state = run(state, { type: 'lane-replied', turn: quiet, fromAi: true }).state
    }
    expect(state.lowEngagementRun).toBe(4)
    const out = say(state, 'mm')
    expect(directiveOf(out)).toEqual({ kind: 'wind-down', reason: 'low-engagement' })
  })

  it('starts the quiet count over after a livelier turn', () => {
    let state = chatting()
    const turns = [2, 2, 2, 3, 2, 2, 2]
    for (const engagementSignal of turns) {
      state = run(state, {
        type: 'lane-replied',
        turn: laneTurn({ engagementSignal }),
        fromAi: true,
      }).state
    }
    expect(state.lowEngagementRun).toBe(3)
    expect(directiveOf(say(state, 'mm')).kind).toBe('memories')
  })

  it('does not count scripted lines toward engagement', () => {
    let state = chatting()
    for (let i = 0; i < 6; i++) {
      state = run(state, {
        type: 'lane-replied',
        turn: laneTurn({ engagementSignal: 1 }),
        fromAi: false,
      }).state
    }
    expect(state.lowEngagementRun).toBe(0)
  })

  it('goes straight to goodbye at the hard limit', () => {
    const ctx = { limits: { ...DEFAULT_LIMITS, hardPersonTurns: 2 } }
    let state = moodAck('happy', ctx)
    state = say(state, 'one', ctx).state
    const out = say(state, 'two', ctx)
    expect(out.state.phase).toBe('goodbye')
    expect(directiveOf(out)).toEqual({ kind: 'goodbye' })
  })

  it('lowers the soft limit for a tired or worried person', () => {
    expect(limitsForMood('tired').softPersonTurns).toBeLessThanOrEqual(8)
    expect(limitsForMood('worried').softPersonTurns).toBeLessThanOrEqual(8)
    expect(limitsForMood('tired').softMinutes).toBeLessThan(DEFAULT_LIMITS.softMinutes)
    expect(limitsForMood('happy')).toEqual(DEFAULT_LIMITS)
    expect(limitsForMood('calm')).toEqual(DEFAULT_LIMITS)
    expect(limitsForMood(null)).toEqual(DEFAULT_LIMITS)
  })

  it('applies the shorter visit when tired', () => {
    let state = moodAck('tired')
    let phase: Phase = state.phase
    for (let i = 0; i < 8 && phase !== 'winding-down'; i++) {
      const out = say(state, `reply ${i}`)
      state = out.state
      phase = state.phase
    }
    expect(phase).toBe('winding-down')
    expect(state.personTurns).toBe(8)
  })

  it('winds down when Lane senses the visit should end', () => {
    const turn = laneTurn({ track: 'closing' })
    const out = run(chatting(), { type: 'lane-replied', turn, fromAi: true })
    expect(out.state.phase).toBe('winding-down')
    expect(out.state.closing).toBe('lane')
  })

  it('ignores a closing track on a scripted line', () => {
    const turn = laneTurn({ track: 'closing' })
    const out = run(chatting(), { type: 'lane-replied', turn, fromAi: false })
    expect(out.state.phase).toBe('reminiscence')
  })
})

describe('when the AI is unavailable', () => {
  it('says goodbye instead of repeating a fallback line', () => {
    const state = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }).state
    const out = say(state, 'I drove a Peterbilt', { aiUnavailable: true })
    expect(out.state.phase).toBe('goodbye')
    expect(out.state.closing).toBe('ai-unavailable')
    expect(directiveOf(out)).toEqual({ kind: 'goodbye' })
  })

  it('still pauses on high distress', () => {
    const out = say(chatting(), 'I fell', { aiUnavailable: true })
    expect(out.step).toEqual({ kind: 'pause' })
    expect(out.state.paused).toBe(true)
  })

  it('still carries out a practice step that is due', () => {
    const ctx = { srtTarget: target(), aiUnavailable: true }
    const state = run(initialState(T0), { type: 'mood-chosen', mood: 'happy' }, ctx).state
    const out = say(state, 'I drove a Peterbilt', ctx)
    expect(out.state.phase).toBe('srt-practice')
    expect(directiveOf(out)).toMatchObject({ kind: 'srt-model' })
  })
})

describe('purity', () => {
  it('never changes the state it is given', () => {
    const ctx = { srtTarget: target() }
    const events: VisitEvent[] = [
      { type: 'mood-chosen', mood: 'happy' },
      { type: 'person-replied', text: 'I drove a Peterbilt' },
      { type: 'person-replied', text: 'It was green' },
      { type: 'lane-replied', turn: laneTurn(), fromAi: true },
      { type: 'person-replied', text: 'Jamie' },
      { type: 'person-replied', text: 'I fell' },
      { type: 'caretaker-resumed' },
      { type: 'person-replied', text: "I'd like to stop" },
      { type: 'caretaker-ended' },
    ]
    let state = initialState(T0)
    for (const event of events) {
      const snapshot = structuredClone(state)
      deepFreeze(state)
      const out = advance(state, event, { now: T0, ...ctx })
      expect(state).toEqual(snapshot)
      state = out.state
    }
  })
})
