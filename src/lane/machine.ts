/**
 * The visit state machine. Pure: (state, event, time) -> new state + what to
 * do next. It never calls the AI, the network, or storage; `session.ts` does
 * that and feeds the results back in as events.
 *
 *   greeting -> mood-acknowledge -> reminiscence <-> srt-practice
 *                                        |
 *                                  winding-down -> goodbye -> ended
 *
 *   distress is reachable from anywhere. High distress pauses the visit
 *   until the caretaker resumes or ends it.
 *
 * The machine, not the AI, decides when practice happens, when the visit
 * winds down, and when to stop and get the caretaker. The AI only chooses
 * the words.
 */
import type { DistressLevel, LaneTurn } from '../ai'
import type { Mood, SRTTarget } from '../data/schemas'
import type { ClosingReason, Directive } from './directives'
import { screenText, worse, type SafetyResult } from './safety'
import {
  dueSrtStep,
  judgeAnswer,
  markPresented,
  recordAnswer,
  srtAllowed,
  startSrt,
  stopSrt,
  type SrtState,
} from './srt'

export const PHASES = [
  'greeting',
  'mood-acknowledge',
  'reminiscence',
  'srt-practice',
  'winding-down',
  'goodbye',
  'distress',
  'ended',
] as const
export type Phase = (typeof PHASES)[number]

/** Every move the machine may make. Anything else is a bug and throws. */
export const ALLOWED_MOVES: Record<Phase, readonly Phase[]> = {
  greeting: ['mood-acknowledge', 'goodbye', 'distress', 'ended'],
  'mood-acknowledge': ['reminiscence', 'srt-practice', 'winding-down', 'goodbye', 'distress', 'ended'],
  reminiscence: ['reminiscence', 'srt-practice', 'winding-down', 'goodbye', 'distress', 'ended'],
  'srt-practice': ['srt-practice', 'reminiscence', 'winding-down', 'goodbye', 'distress', 'ended'],
  'winding-down': ['goodbye', 'distress', 'ended'],
  goodbye: ['ended', 'distress'],
  distress: ['distress', 'reminiscence', 'winding-down', 'goodbye', 'ended'],
  ended: [],
}

export class IllegalTransitionError extends Error {
  constructor(from: Phase, to: Phase, why = 'that move is not allowed') {
    super(`The visit cannot go from "${from}" to "${to}": ${why}.`)
    this.name = 'IllegalTransitionError'
  }
}

/** How long a visit runs before Lane starts to wind it down. Never a hard cut-off mid-sentence. */
export interface VisitLimits {
  /** After this many replies from the person, begin winding down. */
  softPersonTurns: number
  softMinutes: number
  /** After this many, say goodbye. Protects against a visit that never ends. */
  hardPersonTurns: number
  /** This many quiet replies in a row also begins winding down. */
  lowEngagementRun: number
}

export const DEFAULT_LIMITS: VisitLimits = {
  softPersonTurns: 14,
  softMinutes: 20,
  hardPersonTurns: 30,
  lowEngagementRun: 4,
}

/** A tired or worried person gets a shorter, lighter visit. */
export function limitsForMood(mood: Mood | null, base: VisitLimits = DEFAULT_LIMITS): VisitLimits {
  if (mood !== 'tired' && mood !== 'worried') return base
  return {
    ...base,
    softPersonTurns: Math.min(base.softPersonTurns, 8),
    softMinutes: Math.min(base.softMinutes, 12),
  }
}

export interface VisitState {
  phase: Phase
  mood: Mood | null
  /** The most serious distress seen so far in this visit. It never goes back down. */
  distress: DistressLevel
  /** True while the "get the caretaker" panel is up and Lane is silent. */
  paused: boolean
  startedAt: number
  personTurns: number
  lowEngagementRun: number
  closing: ClosingReason | null
  srt: SrtState | null
}

export type VisitEvent =
  | { type: 'mood-chosen'; mood: Mood | null }
  | { type: 'person-replied'; text: string }
  /** `fromAi` is false for scripted lines, which say nothing about engagement. */
  | { type: 'lane-replied'; turn: LaneTurn; fromAi: boolean }
  | { type: 'caretaker-resumed' }
  | { type: 'caretaker-ended' }

export type Step =
  /** Ask Lane (the AI, or a scripted line if it is unavailable) for a turn. */
  | { kind: 'lane'; directive: Directive }
  /** Stop and show the "get the caretaker" panel. Lane says nothing. */
  | { kind: 'pause' }
  /** Nothing to do until the person replies. */
  | { kind: 'wait' }
  | { kind: 'end' }

/** A distress moment to save in the caretaker's log. */
export interface DistressRecord {
  level: 'mild' | 'high'
  source: 'keyword-screen' | 'lane'
  category?: string
  personText?: string
}

export interface Transition {
  state: VisitState
  step: Step
  distress?: DistressRecord
}

export interface MachineContext {
  now: number
  srtTarget?: SRTTarget | null
  limits?: VisitLimits
  /**
   * True when the AI cannot be reached (no key, no internet, repeated
   * failures). Ordinary conversation then ends with a gentle scripted
   * goodbye instead of repeating a fallback line. Practice steps and
   * safety still work, because they need no AI.
   */
  aiUnavailable?: boolean
}

export function initialState(now: number): VisitState {
  return {
    phase: 'greeting',
    mood: null,
    distress: 'none',
    paused: false,
    startedAt: now,
    personTurns: 0,
    lowEngagementRun: 0,
    closing: null,
    srt: null,
  }
}

function move(state: VisitState, to: Phase): VisitState {
  if (!ALLOWED_MOVES[state.phase].includes(to)) throw new IllegalTransitionError(state.phase, to)
  if (to === 'srt-practice' && !srtAllowed({ mood: state.mood, distress: state.distress })) {
    throw new IllegalTransitionError(state.phase, to, 'practice never runs when worried or upset')
  }
  return { ...state, phase: to }
}

/**
 * A request to end the visit. The short phrases ("I'm done", "that's enough")
 * only count when they are the whole reply, so "no more tea, thanks" or
 * "I'm done with my soup" never end a visit by accident.
 */
const STOP_REQUEST =
  /\bi(?:'d| would) like to stop\b|\bi (?:want|need) to stop\b|\b(?:let's|lets|can we) stop\b|^please stop\b|\bstop (?:now|please|talking)\b|^(?:i'm|i am) (?:done|finished|tired of talking)(?: for (?:now|today))?[.!]*$|^that(?:'s| is) enough(?: for (?:now|today))?[.!]*$|^(?:stop|goodbye|bye|bye bye|good night|goodnight)[.!]*$/

/** Did the person ask to end the visit? */
export function isStopRequest(text: string): boolean {
  return STOP_REQUEST.test(text.toLowerCase().replace(/[‘’]/g, "'").trim())
}

function withDistress(state: VisitState, level: DistressLevel): VisitState {
  if (level === 'none') return state
  // Any upset ends practice for the rest of the visit.
  return { ...state, distress: worse(state.distress, level), srt: stopSrt(state.srt) }
}

function close(state: VisitState, to: 'winding-down' | 'goodbye', reason: ClosingReason): VisitState {
  return { ...move(state, to), closing: state.closing ?? reason, srt: stopSrt(state.srt) }
}

function softLimitReason(state: VisitState, limits: VisitLimits, now: number): ClosingReason | null {
  if (state.personTurns >= limits.softPersonTurns) return 'turns'
  if (now - state.startedAt >= limits.softMinutes * 60_000) return 'time'
  if (state.lowEngagementRun >= limits.lowEngagementRun) return 'low-engagement'
  return null
}

function onPersonReplied(state: VisitState, text: string, context: MachineContext): Transition {
  if (state.phase === 'ended') return { state, step: { kind: 'end' } }
  if (state.paused) return { state, step: { kind: 'wait' } }

  const { now } = context
  const limits = limitsForMood(state.mood, context.limits)
  let next: VisitState = { ...state, personTurns: state.personTurns + 1 }

  // 1. Safety first, before anything else and before any AI call.
  const safety: SafetyResult = screenText(text)
  if (safety.level === 'high') {
    next = { ...move(withDistress(next, 'high'), 'distress'), paused: true }
    return {
      state: next,
      step: { kind: 'pause' },
      distress: { level: 'high', source: 'keyword-screen', category: safety.category, personText: text },
    }
  }
  const mild: DistressRecord | undefined =
    safety.level === 'mild'
      ? { level: 'mild', source: 'keyword-screen', category: safety.category, personText: text }
      : undefined

  // 2. The person can always stop, at once, with no extra questions, even
  //    when the same reply sounds upset ("I'm so tired, I'd like to stop").
  if (isStopRequest(text)) {
    if (mild) next = withDistress(next, 'mild')
    if (next.phase === 'goodbye') return { state: move(next, 'ended'), step: { kind: 'end' }, distress: mild }
    return {
      state: close(next, 'goodbye', 'person-asked'),
      step: { kind: 'lane', directive: { kind: 'goodbye' } },
      distress: mild,
    }
  }

  if (mild) {
    next = move(withDistress(next, 'mild'), 'distress')
    return {
      state: next,
      step: { kind: 'lane', directive: { kind: 'comfort', category: safety.category } },
      distress: mild,
    }
  }

  // 3. Phases with only one way forward.
  if (next.phase === 'goodbye') return { state: move(next, 'ended'), step: { kind: 'end' } }
  if (next.phase === 'winding-down') {
    return { state: close(next, 'goodbye', 'turns'), step: { kind: 'lane', directive: { kind: 'goodbye' } } }
  }
  if (next.phase === 'greeting') {
    // They answered in words instead of choosing a mood card.
    return onMoodChosen(next, null, context)
  }

  // 4. A reply to the practice question.
  if (next.srt?.awaiting) {
    const outcome = judgeAnswer(next.srt, text)
    const srt = recordAnswer(next.srt, outcome, now)
    if (outcome === 'correct') {
      return {
        state: move({ ...next, srt }, 'reminiscence'),
        step: { kind: 'lane', directive: { kind: 'srt-affirm', targetId: srt.targetId, answer: srt.answer } },
      }
    }
    const model = dueSrtStep(srt, { mood: next.mood, distress: next.distress }, now)
    if (model) {
      return {
        state: move({ ...next, srt: markPresented(srt, model, now) }, 'srt-practice'),
        step: {
          kind: 'lane',
          directive: { kind: 'srt-model', targetId: model.targetId, answer: model.answer, afterMiss: true },
        },
      }
    }
    next = { ...next, srt }
  }

  // 5. Time to wind down?
  if (next.personTurns >= limits.hardPersonTurns) {
    return { state: close(next, 'goodbye', 'turns'), step: { kind: 'lane', directive: { kind: 'goodbye' } } }
  }
  const reason = softLimitReason(next, limits, now)
  if (reason) {
    return {
      state: close(next, 'winding-down', reason),
      step: { kind: 'lane', directive: { kind: 'wind-down', reason } },
    }
  }

  // 6. A practice step that has come due, woven in between ordinary turns.
  const due = dueSrtStep(next.srt, { mood: next.mood, distress: next.distress }, now)
  if (due && next.srt) {
    const srt = markPresented(next.srt, due, now)
    const directive: Directive =
      due.step === 'model'
        ? { kind: 'srt-model', targetId: due.targetId, answer: due.answer, afterMiss: false }
        : { kind: 'srt-cue', targetId: due.targetId, cue: due.cue, answer: due.answer, firstOfVisit: due.firstOfVisit }
    return { state: move({ ...next, srt }, 'srt-practice'), step: { kind: 'lane', directive } }
  }

  // 7. Otherwise: ordinary, gentle conversation, which needs the AI.
  if (context.aiUnavailable) {
    return {
      state: close(next, 'goodbye', 'ai-unavailable'),
      step: { kind: 'lane', directive: { kind: 'goodbye' } },
    }
  }
  return {
    state: move(next, 'reminiscence'),
    step: { kind: 'lane', directive: { kind: 'memories', gentle: next.distress !== 'none' } },
  }
}

function onMoodChosen(state: VisitState, mood: Mood | null, context: MachineContext): Transition {
  if (state.phase !== 'greeting') return { state, step: { kind: 'wait' } }
  const srt = startSrt(context.srtTarget, { mood, distress: state.distress }, context.now)
  return {
    state: { ...move(state, 'mood-acknowledge'), mood, srt },
    step: { kind: 'lane', directive: { kind: 'mood', mood } },
  }
}

function onLaneReplied(state: VisitState, turn: LaneTurn, fromAi: boolean): Transition {
  if (state.phase === 'ended' || state.paused) return { state, step: { kind: 'wait' } }
  let next = state
  if (fromAi) {
    next = { ...next, lowEngagementRun: turn.engagementSignal <= 2 ? next.lowEngagementRun + 1 : 0 }
  }

  // The AI's own distress flag: the second net behind the local screen.
  if (fromAi && turn.distress.level === 'high') {
    next = { ...move(withDistress(next, 'high'), 'distress'), paused: true }
    return {
      state: next,
      step: { kind: 'pause' },
      distress: { level: 'high', source: 'lane', category: turn.distress.reason ?? undefined },
    }
  }
  let distress: DistressRecord | undefined
  if (fromAi && turn.distress.level === 'mild' && state.distress === 'none') {
    next = withDistress(next, 'mild')
    distress = { level: 'mild', source: 'lane', category: turn.distress.reason ?? undefined }
  }

  if (next.phase === 'goodbye') return { state: move(next, 'ended'), step: { kind: 'end' }, distress }
  // Lane may sense the visit should end ("I'm tired now") before any limit is reached.
  const canClose: Phase[] = ['mood-acknowledge', 'reminiscence', 'srt-practice', 'distress']
  if (fromAi && turn.track === 'closing' && canClose.includes(next.phase)) {
    next = close(next, 'winding-down', 'lane')
  }
  return { state: next, step: { kind: 'wait' }, distress }
}

/** Advance the visit by one event. Pure. */
export function advance(state: VisitState, event: VisitEvent, context: MachineContext): Transition {
  switch (event.type) {
    case 'mood-chosen':
      return onMoodChosen(state, event.mood, context)
    case 'person-replied':
      return onPersonReplied(state, event.text, context)
    case 'lane-replied':
      return onLaneReplied(state, event.turn, event.fromAi)
    case 'caretaker-resumed':
      if (!state.paused) return { state, step: { kind: 'wait' } }
      return {
        state: { ...move(state, 'reminiscence'), paused: false },
        step: { kind: 'lane', directive: { kind: 'resume' } },
      }
    case 'caretaker-ended':
      if (state.phase === 'ended') return { state, step: { kind: 'end' } }
      return {
        state: { ...move(state, 'ended'), paused: false, closing: state.closing ?? 'caretaker', srt: stopSrt(state.srt) },
        step: { kind: 'end' },
      }
  }
}
