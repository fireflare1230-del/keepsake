// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { SRTTargetSchema, type SRTTarget } from '../data/schemas'
import {
  INTERVALS_SEC,
  dueSrtStep,
  finishSrt,
  judgeAnswer,
  keyWords,
  markPresented,
  recordAnswer,
  srtAllowed,
  startSrt,
  stopSrt,
  type SrtGate,
  type SrtOutcome,
  type SrtState,
} from './srt'

const T0 = Date.UTC(2026, 10, 16, 15, 0)
const CALM: SrtGate = { mood: 'calm', distress: 'none' }
const iso = (ms: number): string => new Date(ms).toISOString()

function makeTarget(overrides: Record<string, unknown> = {}): SRTTarget {
  return SRTTargetSchema.parse({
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
}

const practiced = (overrides: Record<string, unknown> = {}): SRTTarget =>
  makeTarget({ lastPracticedAt: iso(T0 - 86_400_000), ...overrides })

function start(target: SRTTarget, now = T0, gate: SrtGate = CALM): SrtState {
  const state = startSrt(target, gate, now)
  if (!state) throw new Error('expected practice to start')
  return state
}

/** Present whatever is due now, then answer it. Returns the new state. */
function present(state: SrtState, now: number): SrtState {
  const step = dueSrtStep(state, CALM, now)
  if (!step) throw new Error('nothing due')
  return markPresented(state, step, now)
}

describe('INTERVALS_SEC', () => {
  it('is the expanding ladder', () => {
    expect([...INTERVALS_SEC]).toEqual([0, 60, 120, 240, 480, 960])
  })
})

describe('srtAllowed', () => {
  it('is false when worried', () => {
    expect(srtAllowed({ mood: 'worried', distress: 'none' })).toBe(false)
  })
  it.each(['mild', 'high'] as const)('is false with %s distress', (distress) => {
    expect(srtAllowed({ mood: 'happy', distress })).toBe(false)
  })
  it.each(['happy', 'calm', 'tired', null] as const)('is true for mood %s when calm', (mood) => {
    expect(srtAllowed({ mood, distress: 'none' })).toBe(true)
  })
})

describe('startSrt', () => {
  it.each([[null], [undefined]])('returns null for %s', (target) => {
    expect(startSrt(target, CALM, T0)).toBeNull()
  })

  it.each(['draft', 'paused', 'learned'])('returns null for a %s target', (status) => {
    expect(startSrt(makeTarget({ status }), CALM, T0)).toBeNull()
  })

  it('returns null for an empty cue', () => {
    const target = { ...makeTarget(), cue: '   ' }
    expect(startSrt(target, CALM, T0)).toBeNull()
  })

  it('returns null when worried', () => {
    expect(startSrt(makeTarget(), { mood: 'worried', distress: 'none' }, T0)).toBeNull()
  })

  it.each(['mild', 'high'] as const)('returns null with %s distress', (distress) => {
    expect(startSrt(makeTarget(), { mood: 'happy', distress }, T0)).toBeNull()
  })

  it('starts a never-practiced target with the answer first', () => {
    const state = start(makeTarget())
    const step = dueSrtStep(state, CALM, T0)
    expect(step).toMatchObject({ step: 'model', firstOfVisit: false, intervalIndex: 0 })
  })

  it('starts a practiced target with the question', () => {
    const state = start(practiced({ intervalIndex: 3 }))
    const step = dueSrtStep(state, CALM, T0)
    expect(step).toMatchObject({ step: 'cue', firstOfVisit: true, intervalIndex: 3 })
    expect(state.lastSuccessIndex).toBe(2)
  })

  it('clamps a stored index that is out of range', () => {
    const state = start(practiced({ intervalIndex: 99 }))
    expect(state.intervalIndex).toBe(INTERVALS_SEC.length - 1)
  })
})

describe('errorless flow', () => {
  it('gives the answer, asks, and climbs the ladder', () => {
    let state = start(makeTarget())

    const model = dueSrtStep(state, CALM, T0)
    expect(model?.step).toBe('model')
    state = markPresented(state, model!, T0)

    expect(dueSrtStep(state, CALM, T0 - 1)).toBeNull()
    const cue = dueSrtStep(state, CALM, T0)
    expect(cue).toMatchObject({ step: 'cue', intervalIndex: 0, firstOfVisit: false })
    state = markPresented(state, cue!, T0)
    expect(state.awaiting).not.toBeNull()

    const gaps = [60, 120, 240, 480, 960, 960]
    let now = T0
    for (const gap of gaps) {
      state = recordAnswer(state, 'correct', now)
      expect(state.next).toMatchObject({ step: 'cue', dueAt: now + gap * 1000 })
      now += gap * 1000
      state = present(state, now)
    }
    expect(state.intervalIndex).toBe(INTERVALS_SEC.length - 1)
  })
})

describe('dueSrtStep', () => {
  it('is null for a missing state', () => {
    expect(dueSrtStep(null, CALM, T0)).toBeNull()
  })

  it('is null before dueAt and set at or after it', () => {
    let state = start(makeTarget())
    state = markPresented(state, dueSrtStep(state, CALM, T0)!, T0)
    state = markPresented(state, dueSrtStep(state, CALM, T0)!, T0)
    state = recordAnswer(state, 'correct', T0)
    expect(dueSrtStep(state, CALM, T0 + 59_999)).toBeNull()
    expect(dueSrtStep(state, CALM, T0 + 60_000)?.step).toBe('cue')
    expect(dueSrtStep(state, CALM, T0 + 600_000)?.step).toBe('cue')
  })

  it('is null while awaiting an answer', () => {
    let state = start(practiced())
    state = markPresented(state, dueSrtStep(state, CALM, T0)!, T0)
    expect(state.awaiting).not.toBeNull()
    expect(dueSrtStep(state, CALM, T0 + 10_000_000)).toBeNull()
  })

  it('is null after stopSrt', () => {
    const state = stopSrt(start(practiced()))
    expect(dueSrtStep(state, CALM, T0)).toBeNull()
  })

  it('is null when the gate is closed', () => {
    const state = start(practiced())
    expect(dueSrtStep(state, { mood: 'worried', distress: 'none' }, T0)).toBeNull()
    expect(dueSrtStep(state, { mood: 'happy', distress: 'mild' }, T0)).toBeNull()
  })
})

describe('failure fallback', () => {
  /** Climb with correct answers until the next question is at the given index. */
  function climbTo(index: number): { state: SrtState; now: number } {
    let state = start(makeTarget())
    let now = T0
    state = present(state, now) // model
    state = present(state, now) // cue at 0
    while (state.intervalIndex < index) {
      state = recordAnswer(state, 'correct', now)
      now = state.next!.dueAt
      state = present(state, now)
    }
    return { state, now }
  }

  it.each(['incorrect', 'dont-know', 'no-answer'] as const)(
    'on %s gives the answer now and drops to the last success',
    (outcome) => {
      const { state, now } = climbTo(3)
      expect(state.intervalIndex).toBe(3)
      const after = recordAnswer(state, outcome, now)
      expect(after.intervalIndex).toBe(2)
      expect(after.awaiting).toBeNull()
      expect(after.next).toMatchObject({ step: 'model', dueAt: now })
      expect(dueSrtStep(after, CALM, now)?.step).toBe('model')
    }
  )

  it('climbs again from there after the answer and a correct reply', () => {
    const { state, now } = climbTo(3)
    let after = recordAnswer(state, 'incorrect', now)
    after = present(after, now) // model
    expect(after.next).toMatchObject({ step: 'cue', dueAt: now + 120_000 })
    after = present(after, now + 120_000) // cue at index 2
    expect(after.awaiting?.intervalIndex).toBe(2)
    after = recordAnswer(after, 'correct', now + 120_000)
    expect(after.intervalIndex).toBe(3)
    expect(after.next?.dueAt).toBe(now + 120_000 + 240_000)
  })

  it('drops to index 0 when nothing has worked yet', () => {
    let state = start(makeTarget())
    state = present(state, T0)
    state = present(state, T0)
    const after = recordAnswer(state, 'incorrect', T0)
    expect(after.intervalIndex).toBe(0)
    expect(after.next?.step).toBe('model')
  })
})

describe('recordAnswer', () => {
  it('returns the same state without a pending question', () => {
    const state = start(makeTarget())
    expect(recordAnswer(state, 'correct', T0)).toBe(state)
  })
})

describe('attempts', () => {
  it('logs each step with unique ids and ISO times', () => {
    let state = start(practiced())
    state = present(state, T0) // first cue
    state = recordAnswer(state, 'incorrect', T0 + 1000)
    state = present(state, T0 + 2000) // model
    state = present(state, T0 + 2000 + 60_000) // cue again (index 0 after miss)
    state = recordAnswer(state, 'correct', T0 + 70_000)

    expect(state.attempts.map((a) => [a.phase, a.outcome, a.firstOfVisit])).toEqual([
      ['cue', 'presented', true],
      ['recall', 'incorrect', true],
      ['model', 'presented', false],
      ['cue', 'presented', false],
      ['recall', 'correct', false],
    ])
    const ids = state.attempts.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const attempt of state.attempts) {
      expect(attempt.ts).toBe(new Date(attempt.ts).toISOString())
      expect(attempt.targetId).toBe('t1')
    }
  })

  it.each(['dont-know', 'no-answer'] as const)('records the %s outcome', (outcome) => {
    let state = start(practiced())
    state = present(state, T0)
    state = recordAnswer(state, outcome, T0)
    expect(state.attempts[state.attempts.length - 1]?.outcome).toBe(outcome)
  })
})

describe('stopSrt', () => {
  it('is null for null', () => {
    expect(stopSrt(null)).toBeNull()
  })

  it('clears awaiting and next', () => {
    let state = start(practiced())
    state = present(state, T0)
    const stopped = stopSrt(state)
    expect(stopped).toMatchObject({ stopped: true, awaiting: null, next: null })
  })
})

describe('finishSrt', () => {
  it('returns null when nothing was practiced', () => {
    expect(finishSrt(makeTarget(), start(makeTarget()), T0)).toBeNull()
    expect(finishSrt(makeTarget(), null, T0)).toBeNull()
  })

  it('returns null for a different target', () => {
    let state = start(practiced())
    state = present(state, T0)
    expect(finishSrt(makeTarget({ id: 'other' }), state, T0)).toBeNull()
  })

  it('carries the ladder step forward and stamps the time', () => {
    const target = practiced({ intervalIndex: 2 })
    let state = start(target)
    state = present(state, T0)
    state = recordAnswer(state, 'correct', T0)
    const saved = finishSrt(target, state, T0 + 5000)
    expect(saved).toMatchObject({
      intervalIndex: 3,
      lastPracticedAt: iso(T0 + 5000),
      updatedAt: iso(T0 + 5000),
    })
  })

  it('adds one to the streak after a first-try success', () => {
    const target = practiced({ firstTryStreak: 1 })
    let state = start(target)
    state = present(state, T0)
    state = recordAnswer(state, 'correct', T0)
    expect(finishSrt(target, state, T0)?.firstTryStreak).toBe(2)
  })

  it('resets the streak after a first-try miss', () => {
    const target = practiced({ firstTryStreak: 2 })
    let state = start(target)
    state = present(state, T0)
    state = recordAnswer(state, 'dont-know', T0)
    const saved = finishSrt(target, state, T0)
    expect(saved?.firstTryStreak).toBe(0)
    expect(saved?.status).toBe('active')
  })

  it('leaves the streak alone when the first question was never asked', () => {
    const target = makeTarget({ firstTryStreak: 2 })
    let state = start(target)
    state = present(state, T0) // model only
    expect(finishSrt(target, state, T0)?.firstTryStreak).toBe(2)
  })
})

describe('becoming learned', () => {
  /** One visit: the first question is answered with `outcome`. Returns the updated target. */
  function visit(target: SRTTarget, day: number, outcome: SrtOutcome): SRTTarget {
    const now = T0 + day * 86_400_000
    let state = start(target, now)
    state = present(state, now)
    state = recordAnswer(state, outcome, now)
    const saved = finishSrt(target, state, now)
    if (!saved) throw new Error('expected a result')
    return { ...target, ...saved }
  }

  it('needs three first-try successes in a row', () => {
    let target = practiced()
    target = visit(target, 1, 'correct')
    expect(target.status).toBe('active')
    target = visit(target, 2, 'correct')
    expect(target.status).toBe('active')
    expect(target.firstTryStreak).toBe(2)
    target = visit(target, 3, 'correct')
    expect(target.status).toBe('learned')
  })

  it('needs three more after a miss', () => {
    let target = practiced()
    target = visit(target, 1, 'correct')
    target = visit(target, 2, 'incorrect')
    expect(target.firstTryStreak).toBe(0)
    target = visit(target, 3, 'correct')
    target = visit(target, 4, 'correct')
    expect(target.status).toBe('active')
    target = visit(target, 5, 'correct')
    expect(target.status).toBe('learned')
  })

  it('honors a different learnedAfter', () => {
    let target = practiced({ learnedAfter: 2 })
    target = visit(target, 1, 'correct')
    expect(target.status).toBe('active')
    target = visit(target, 2, 'correct')
    expect(target.status).toBe('learned')
  })
})

describe('keyWords and judgeAnswer', () => {
  const helper = { cue: 'Who is your helper today?', answer: "My helper's name is Jamie" }

  it('keeps only the words that carry the answer', () => {
    expect(keyWords(helper.cue, helper.answer)).toEqual(['jamie'])
  })

  it.each(['Jamie', 'jamie', "It's Jamie!", 'Jaime', "I think it's Jamie"])(
    'accepts "%s"',
    (reply) => {
      expect(judgeAnswer(helper, reply)).toBe('correct')
    }
  )

  it.each(["I don't know", "I'm not sure", 'Can you tell me?', 'I forget'])(
    'hears "%s" as not knowing',
    (reply) => {
      expect(judgeAnswer(helper, reply)).toBe('dont-know')
    }
  )

  it.each(['', '  '])('hears %j as no answer', (reply) => {
    expect(judgeAnswer(helper, reply)).toBe('no-answer')
  })

  it.each(['Ruth', 'June'])('treats "%s" as a different answer', (reply) => {
    expect(judgeAnswer(helper, reply)).toBe('incorrect')
  })

  it('accepts a day of the week said in a sentence', () => {
    const day = { cue: 'What day do you go to the day center?', answer: 'Tuesday' }
    expect(judgeAnswer(day, 'tuesday')).toBe('correct')
    expect(judgeAnswer(day, 'On Tuesday')).toBe('correct')
    expect(judgeAnswer(day, 'Friday')).toBe('incorrect')
  })
})
