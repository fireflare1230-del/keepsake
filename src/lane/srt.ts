/**
 * The spaced-retrieval practice engine. Pure functions, no clock of its own,
 * no network, no AI: every function takes the current time and returns a new
 * state, so it behaves the same every time and is fully testable.
 *
 * What it does, in plain words:
 *  - The caretaker picks ONE thing worth practicing, as a gentle question
 *    (the cue) and a single answer: "Who is your helper today?" / "Jamie".
 *  - Errorless learning: the answer is always given before it is asked for.
 *    A brand-new target starts with Lane simply saying the answer.
 *  - Inside a visit the question comes back after growing gaps, about
 *    0s, 1, 2, 4, 8, then 16 minutes, woven between ordinary conversation.
 *  - If the person does not have it, Lane kindly gives the answer at once,
 *    invites them to say it together, and the gap drops back to the last one
 *    that worked. Nobody is ever told "no" or "wrong".
 *  - Each later visit opens with the question. A right answer on that first
 *    try, three visits in a row (configurable), marks the target "learned".
 *  - Practice never runs when the person feels worried or shows any distress.
 *
 * The gaps and the "three visits" rule are a design heuristic based on
 * published spaced-retrieval studies. They are not a clinical protocol, and
 * the app does not claim that practice improves memory.
 */
import type { DistressLevel } from '../ai'
import type { Mood, SRTAttempt, SRTTarget } from '../data/schemas'

/** Seconds to wait before asking again, by step on the ladder. */
export const INTERVALS_SEC = [0, 60, 120, 240, 480, 960] as const
const TOP = INTERVALS_SEC.length - 1

export type SrtOutcome = 'correct' | 'incorrect' | 'dont-know' | 'no-answer'
export type SrtStepKind = 'model' | 'cue'

export interface SrtGate {
  mood: Mood | null
  distress: DistressLevel
}

export interface SrtState {
  targetId: string
  cue: string
  answer: string
  /** Step on the ladder used for the next question. Carried between visits. */
  intervalIndex: number
  /** Last step answered correctly, or -1 if none yet. */
  lastSuccessIndex: number
  /** What Lane should do next, and when (milliseconds since 1970). */
  next: { step: SrtStepKind; dueAt: number; firstOfVisit: boolean } | null
  /** Set while a question has been asked and the reply is still to come. */
  awaiting: { askedAt: number; intervalIndex: number; firstOfVisit: boolean } | null
  /** How the first question of this visit went; this is what "learned" counts. */
  firstCue: 'not-asked' | 'correct' | 'missed'
  /** True once practice has been stopped for the rest of this visit. */
  stopped: boolean
  attempts: SRTAttempt[]
}

/** One practice step for Lane to carry out now. */
export interface SrtStep {
  step: SrtStepKind
  targetId: string
  cue: string
  answer: string
  firstOfVisit: boolean
  intervalIndex: number
}

/** Practice is only for calm moments. */
export function srtAllowed(gate: SrtGate): boolean {
  return gate.mood !== 'worried' && gate.distress === 'none'
}

const clampIndex = (index: number): number => Math.max(0, Math.min(TOP, Math.round(index) || 0))
const iso = (ms: number): string => new Date(ms).toISOString()

function withAttempt(
  state: SrtState,
  now: number,
  attempt: Pick<SRTAttempt, 'phase' | 'outcome' | 'intervalIndex' | 'firstOfVisit'>
): SRTAttempt[] {
  return [
    ...state.attempts,
    { id: `${state.targetId}:${now}:${state.attempts.length}`, targetId: state.targetId, ts: iso(now), ...attempt },
  ]
}

/**
 * Begin practice for this visit, or return null when there is nothing to
 * practice (no active target, no cue, a worried mood, or any distress).
 */
export function startSrt(target: SRTTarget | null | undefined, gate: SrtGate, now: number): SrtState | null {
  if (!target || target.status !== 'active' || !target.cue.trim() || !target.answer.trim()) return null
  if (!srtAllowed(gate)) return null
  const practicedBefore = !!target.lastPracticedAt
  const intervalIndex = practicedBefore ? clampIndex(target.intervalIndex) : 0
  return {
    targetId: target.id,
    cue: target.cue.trim(),
    answer: target.answer.trim(),
    intervalIndex,
    lastSuccessIndex: practicedBefore ? intervalIndex - 1 : -1,
    // A target seen before opens with the question. A new one opens with the answer.
    next: practicedBefore
      ? { step: 'cue', dueAt: now, firstOfVisit: true }
      : { step: 'model', dueAt: now, firstOfVisit: false },
    awaiting: null,
    firstCue: 'not-asked',
    stopped: false,
    attempts: [],
  }
}

/** The practice step that is due right now, if any. */
export function dueSrtStep(state: SrtState | null, gate: SrtGate, now: number): SrtStep | null {
  if (!state || state.stopped || state.awaiting || !state.next) return null
  if (!srtAllowed(gate) || now < state.next.dueAt) return null
  return {
    step: state.next.step,
    targetId: state.targetId,
    cue: state.cue,
    answer: state.answer,
    firstOfVisit: state.next.firstOfVisit,
    intervalIndex: state.intervalIndex,
  }
}

/** Record that Lane has just said the answer (model) or asked the question (cue). */
export function markPresented(state: SrtState, step: SrtStep, now: number): SrtState {
  if (step.step === 'model') {
    return {
      ...state,
      attempts: withAttempt(state, now, {
        phase: 'model',
        outcome: 'presented',
        intervalIndex: state.intervalIndex,
        firstOfVisit: false,
      }),
      // After hearing the answer, the question follows after the current gap.
      next: {
        step: 'cue',
        dueAt: now + INTERVALS_SEC[state.intervalIndex] * 1000,
        firstOfVisit: false,
      },
    }
  }
  return {
    ...state,
    attempts: withAttempt(state, now, {
      phase: 'cue',
      outcome: 'presented',
      intervalIndex: state.intervalIndex,
      firstOfVisit: step.firstOfVisit,
    }),
    next: null,
    awaiting: { askedAt: now, intervalIndex: state.intervalIndex, firstOfVisit: step.firstOfVisit },
  }
}

/**
 * Record the person's reply to the question.
 *  - Correct: step up the ladder; the next question comes after a longer gap.
 *  - Anything else: Lane gives the answer straight away (`next` is a model
 *    step due now) and the gap drops back to the last one that worked.
 */
export function recordAnswer(state: SrtState, outcome: SrtOutcome, now: number): SrtState {
  const asked = state.awaiting
  if (!asked) return state
  const attempts = withAttempt(state, now, {
    phase: 'recall',
    outcome,
    intervalIndex: asked.intervalIndex,
    firstOfVisit: asked.firstOfVisit,
  })
  if (outcome === 'correct') {
    const intervalIndex = Math.min(TOP, asked.intervalIndex + 1)
    return {
      ...state,
      attempts,
      awaiting: null,
      lastSuccessIndex: asked.intervalIndex,
      intervalIndex,
      next: { step: 'cue', dueAt: now + INTERVALS_SEC[intervalIndex] * 1000, firstOfVisit: false },
      firstCue: asked.firstOfVisit ? 'correct' : state.firstCue,
    }
  }
  return {
    ...state,
    attempts,
    awaiting: null,
    intervalIndex: Math.max(0, state.lastSuccessIndex),
    next: { step: 'model', dueAt: now, firstOfVisit: false },
    firstCue: asked.firstOfVisit ? 'missed' : state.firstCue,
  }
}

/**
 * Stop practice for the rest of the visit (worry or distress appeared, or
 * the visit is ending). A question still waiting for an answer is dropped
 * without counting against anyone.
 */
export function stopSrt(state: SrtState | null): SrtState | null {
  return state ? { ...state, stopped: true, awaiting: null, next: null } : null
}

/**
 * What to save on the target when the visit ends, or null if nothing was
 * practiced. Carries the ladder step forward and updates the streak of
 * first-try successes; enough of those in a row marks it "learned".
 */
export function finishSrt(
  target: SRTTarget,
  state: SrtState | null,
  now: number
): Pick<SRTTarget, 'intervalIndex' | 'lastPracticedAt' | 'firstTryStreak' | 'status' | 'updatedAt'> | null {
  if (!state || state.targetId !== target.id || state.attempts.length === 0) return null
  const firstTryStreak =
    state.firstCue === 'correct'
      ? target.firstTryStreak + 1
      : state.firstCue === 'missed'
        ? 0
        : target.firstTryStreak
  return {
    intervalIndex: clampIndex(state.intervalIndex),
    lastPracticedAt: iso(now),
    firstTryStreak,
    status: firstTryStreak >= target.learnedAfter ? 'learned' : target.status,
    updatedAt: iso(now),
  }
}

/* ------------------------------ judging a reply --------------------------- */

const FILLER = new Set([
  'a', 'an', 'the', 'is', 'its', "it's", 'it', 'my', 'your', 'his', 'her', 'their', 'our', 'i',
  'you', 'name', 'named', 'called', 'and', 'of', 'to', 'in', 'on', 'at', 'for', 'think', 'that',
  'this', 'was', 'are', 'am', 'be', 'me', 'he', 'she', 'they', 'we', 'today', 'now', 'here',
]) // prettier-ignore

const DONT_KNOW =
  /\b(not sure|no idea|do not (know|remember|recall)|can not (remember|recall|think)|forget|forgot|tell me|what is it|who is it|you tell)\b/

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\b(don't|dont)\b/g, 'do not')
    .replace(/\b(can't|cant|cannot)\b/g, 'can not')
    .replace(/'s\b/g, '')
    .replace(/[^a-z0-9' ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * Edit distance where swapping two neighboring letters counts as one slip
 * ("Jaime" for "Jamie"), for forgiving small slips of speech or spelling.
 */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  )
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }
  return d[a.length][b.length]
}

function close(expected: string, said: string): boolean {
  if (expected === said) return true
  const slack = expected.length >= 8 ? 2 : expected.length >= 4 ? 1 : 0
  return slack > 0 && distance(expected, said) <= slack
}

/** The words of the answer that actually carry it ("Jamie", not "my helper's name is"). */
export function keyWords(cue: string, answer: string): string[] {
  const inCue = new Set(words(cue))
  const all = words(answer)
  const meaningful = all.filter((word) => !FILLER.has(word))
  const fresh = meaningful.filter((word) => !inCue.has(word))
  return fresh.length ? fresh : meaningful.length ? meaningful : all
}

/**
 * Decide how the person's reply went. Generous on purpose: the answer said
 * anywhere in the reply, with small slips forgiven, counts as correct.
 */
export function judgeAnswer(target: Pick<SrtState, 'cue' | 'answer'>, reply: string): SrtOutcome {
  const said = words(reply)
  if (!said.length) return 'no-answer'
  const needed = keyWords(target.cue, target.answer)
  if (needed.length && needed.every((word) => said.some((heard) => close(word, heard)))) {
    return 'correct'
  }
  return DONT_KNOW.test(said.join(' ')) ? 'dont-know' : 'incorrect'
}
