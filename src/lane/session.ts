/**
 * LaneSession: one visit, from hello to goodbye.
 *
 * This is where the pure pieces meet the AI:
 *
 *   the person's words -> safety screen + state machine (machine.ts)
 *                      -> a directive ("acknowledge the mood", "ask the cue")
 *                      -> the AI writes the words (or a scripted line)
 *                      -> the output guard checks them (outputGuard.ts)
 *                      -> shown to the person
 *
 * It holds no React and touches no storage. When the visit ends, `result()`
 * returns everything worth saving, and the screen hands it to the data layer.
 *
 * Inputs are handled strictly one at a time, in order. The single exception
 * is a possible emergency: a reply that trips the safety screen cancels any
 * AI request still in flight, so the "get the caretaker" panel appears at
 * once instead of waiting behind a slow reply.
 */
import { STOP_REPLY, safeChatTurn, type AiErrorKind, type AiProvider, type ChatTurn, type LaneTurn } from '../ai'
import type { Mood, PatientProfile, RecordInput, SRTTarget, Turn } from '../data/schemas'
import type { Directive } from './directives'
import {
  advance,
  initialState,
  type DistressRecord,
  type Phase,
  type Step,
  type VisitEvent,
  type VisitLimits,
  type VisitState,
} from './machine'
import { checkLaneTurn, describeGuard } from './outputGuard'
import { caretakerPanel, describeAction, screenText, type CaretakerPanel } from './safety'
import { greetingTurn, scriptedTurn } from './scripts'
import { finishSrt } from './srt'
import {
  buildLaneInstructions,
  buildProfileBlock,
  directiveNote,
  type PriorVisitNote,
} from './systemPrompt'

/** Failures that will not fix themselves during this visit. */
const PERMANENT: ReadonlySet<AiErrorKind> = new Set([
  'no-key',
  'not-configured',
  'bad-key',
  'browser-blocked',
  'billing',
  'permission',
  'model-not-found',
])

/** After this many fallback lines in a row, the visit ends gently. */
const MAX_CONSECUTIVE_FALLBACKS = 2

/** The only replies offered with a practice question: no hints, no wrong answers. */
const CUE_REPLIES = ["I'm not sure", 'Can you tell me?', STOP_REPLY]

export interface LaneSessionOptions {
  provider: AiProvider
  profile: PatientProfile
  visitId: string
  caretakerName?: string
  caretakerPhone?: string
  /** The one active practice target, if the caretaker set one. */
  srtTarget?: SRTTarget | null
  /** Newest first; at most five are used. */
  priorVisits?: PriorVisitNote[]
  limits?: VisitLimits
  /** A caretaker's practice run: nothing counts toward practice or the distress log. */
  preview?: boolean
  now?: () => number
  newId?: () => string
}

/** Something the caretaker should know about. Never shown to the person. */
export interface SessionProblem {
  at: string
  message: string
  detail?: string
}

export interface SessionUpdate {
  phase: Phase
  /** Lane's new line, when this step produced one. */
  lane: LaneTurn | null
  /** Who wrote `lane`: the AI, or a scripted line. */
  source: 'ai' | 'scripted' | null
  /** When set, show the large "get the caretaker" panel. Lane is paused. */
  panel: CaretakerPanel | null
  ended: boolean
}

export interface VisitResult {
  visit: RecordInput<'visit'>
  distressEvents: RecordInput<'distressEvent'>[]
  /** Changes to save on the practice target, or null when nothing was practiced. */
  srtUpdate: ReturnType<typeof finishSrt>
  /** Topics Lane noted, in order, without repeats. */
  topics: string[]
  /** The AI's engagement readings, one per AI turn. */
  engagement: number[]
  problems: SessionProblem[]
}

interface LaneOutcome {
  turn: LaneTurn
  source: 'ai' | 'scripted'
  /** True when the distress and engagement readings came from the AI. */
  signalsFromAi: boolean
}

export class LaneSession {
  readonly problems: SessionProblem[] = []
  private state: VisitState
  private readonly chat: ChatTurn[] = []
  private readonly transcript: Turn[] = []
  private readonly distressEvents: RecordInput<'distressEvent'>[] = []
  private readonly topics: string[] = []
  private readonly engagement: number[] = []
  private readonly instructions: string
  private readonly profileBlock: string
  private readonly now: () => number
  private readonly newId: () => string
  private queue: Promise<unknown> = Promise.resolve()
  /** Cancels every step queued before an emergency or the caretaker's "end". */
  private cancel = new AbortController()
  private consecutiveFallbacks = 0
  private permanentFailure = false
  private aiTurns = 0
  private endedAt: number | null = null

  constructor(private readonly options: LaneSessionOptions) {
    this.now = options.now ?? Date.now
    this.newId = options.newId ?? (() => crypto.randomUUID())
    this.state = initialState(this.now())
    this.instructions = buildLaneInstructions()
    this.profileBlock = buildProfileBlock({
      profile: options.profile,
      caretakerName: options.caretakerName,
      priorVisits: options.priorVisits,
    })
  }

  get phase(): Phase {
    return this.state.phase
  }

  get paused(): boolean {
    return this.state.paused
  }

  /** The scripted hello. Needs no network, and always says Lane is an AI. */
  start(): SessionUpdate {
    if (this.chat.length) return this.update(null, null)
    const turn = greetingTurn(this.scriptContext(), new Date(this.now()).getHours())
    this.addLane(turn)
    return this.update(turn, 'scripted')
  }

  /** The person chose a mood card (or `null` to skip). */
  chooseMood(mood: Mood | null): Promise<SessionUpdate> {
    if (!this.chat.length) this.start()
    return this.enqueue((signal) => this.dispatch({ type: 'mood-chosen', mood }, signal))
  }

  /** The person said or tapped something. */
  reply(text: string): Promise<SessionUpdate> {
    if (!this.chat.length) this.start()
    // Screen at once: a possible emergency must not wait behind a slow reply,
    // or behind a step that is queued but has not started yet.
    if (screenText(text).level === 'high') this.cancelPending()
    return this.enqueue((signal) => {
      if (this.state.phase === 'ended') return Promise.resolve(this.update(null, null))
      const said = text.trim()
      if (said) this.transcript.push({ role: 'person', text: said, ts: this.iso() })
      this.chat.push({ role: 'person', text })
      return this.dispatch({ type: 'person-replied', text }, signal)
    })
  }

  /** The caretaker checked in after a pause and the visit carries on. */
  resume(): Promise<SessionUpdate> {
    return this.enqueue((signal) => this.dispatch({ type: 'caretaker-resumed' }, signal))
  }

  /** The caretaker ended the visit. Cancels anything in flight or queued. */
  end(): Promise<SessionUpdate> {
    this.cancelPending()
    return this.enqueue((signal) => this.dispatch({ type: 'caretaker-ended' }, signal))
  }

  /** Everything worth saving. Safe to call at any time (for a resumable draft too). */
  result(): VisitResult {
    const now = this.endedAt ?? this.now()
    const { srtTarget, preview } = this.options
    const visit: RecordInput<'visit'> = {
      id: this.options.visitId,
      profileId: this.options.profile.id,
      startedAt: new Date(this.state.startedAt).toISOString(),
      endedAt: this.endedAt === null ? undefined : new Date(this.endedAt).toISOString(),
      mood: this.state.mood ?? undefined,
      transcript: [...this.transcript],
      srtAttempts: preview ? [] : [...(this.state.srt?.attempts ?? [])],
      durationSec: Math.max(0, Math.round((now - this.state.startedAt) / 1000)),
      completed: this.state.phase === 'ended',
      preview: preview ? true : undefined,
      mode: this.aiTurns > 0 ? 'ai' : 'scripted',
    }
    return {
      visit,
      distressEvents: [...this.distressEvents],
      srtUpdate: srtTarget && !preview ? finishSrt(srtTarget, this.state.srt, now) : null,
      topics: [...this.topics],
      engagement: [...this.engagement],
      problems: [...this.problems],
    }
  }

  /* -------------------------------- internals ----------------------------- */

  /** Abort every step queued so far. Steps queued after this get a fresh signal. */
  private cancelPending(): void {
    this.cancel.abort()
    this.cancel = new AbortController()
  }

  private enqueue(task: (signal: AbortSignal) => Promise<SessionUpdate>): Promise<SessionUpdate> {
    // The signal is taken now, when the step is queued, not when it runs.
    const signal = this.cancel.signal
    const start = () => task(signal)
    const run = this.queue.then(start, start).catch((error: unknown) => {
      // A bug must never reach the person. Note it for the caretaker and carry on.
      this.problem('Something unexpected happened in the visit, so Lane paused for a moment.', error)
      return this.update(null, null)
    })
    this.queue = run
    return run
  }

  private async dispatch(event: VisitEvent, signal: AbortSignal): Promise<SessionUpdate> {
    const transition = advance(this.state, event, this.machineContext())
    this.state = transition.state
    if (transition.distress) this.logDistress(transition.distress)
    return this.carryOut(transition.step, signal)
  }

  private async carryOut(step: Step, signal: AbortSignal): Promise<SessionUpdate> {
    if (step.kind === 'end') {
      this.finish()
      return this.update(null, null)
    }
    if (step.kind !== 'lane') return this.update(null, null)

    const outcome = await this.laneTurn(step.directive, signal)
    if (!outcome) return this.update(null, null) // cancelled: an emergency or the caretaker took over
    this.addLane(outcome.turn)
    const after = advance(
      this.state,
      { type: 'lane-replied', turn: outcome.turn, fromAi: outcome.signalsFromAi },
      this.machineContext()
    )
    this.state = after.state
    if (after.distress) this.logDistress(after.distress)
    if (after.step.kind === 'end') this.finish()
    // The AI itself flagged a possible emergency. Lane goes quiet and only the
    // calm "get the caretaker" panel shows. The line stays in the visit log.
    if (after.step.kind === 'pause') return this.update(null, null)
    return this.update(outcome.turn, outcome.source)
  }

  /** Get Lane's words for this directive: from the AI if possible, scripted if not. */
  private async laneTurn(directive: Directive, signal: AbortSignal): Promise<LaneOutcome | null> {
    // Cancelled before it started: an emergency or the caretaker took over.
    if (signal.aborted) return null
    const context = this.scriptContext()
    const scripted = (): LaneOutcome => ({
      turn: scriptedTurn(directive, context),
      source: 'scripted',
      signalsFromAi: false,
    })
    const note = directiveNote(directive, context)
    if (note) this.chat.push({ role: 'app', text: note })
    if (this.aiUnavailable()) return scripted()

    try {
      const outcome = await safeChatTurn(this.options.provider, {
        instructions: this.instructions,
        profile: this.profileBlock,
        turns: [...this.chat],
        signal,
      })
      if (outcome.source === 'fallback') {
        this.consecutiveFallbacks += 1
        if (outcome.problem && PERMANENT.has(outcome.problem.kind)) this.permanentFailure = true
        this.problem(outcome.problem?.caretakerMessage ?? 'Lane could not reach the AI.', outcome.problem?.detail)
        return scripted()
      }

      this.consecutiveFallbacks = 0
      const turn = shapeTurn(outcome.turn, directive)
      const guard = checkLaneTurn(turn, this.options.profile, directive)
      if (!guard.ok) {
        this.problem(describeGuard(guard.reason), guard.detail)
        // Keep the AI's readings of distress and engagement; replace only the words.
        const safe = scriptedTurn(directive, context)
        return {
          turn: { ...safe, distress: turn.distress, engagementSignal: turn.engagementSignal },
          source: 'scripted',
          signalsFromAi: true,
        }
      }
      this.aiTurns += 1
      return { turn, source: 'ai', signalsFromAi: true }
    } catch {
      return null // only an abort reaches here
    }
  }

  private aiUnavailable(): boolean {
    return this.permanentFailure || this.consecutiveFallbacks >= MAX_CONSECUTIVE_FALLBACKS
  }

  private machineContext() {
    return {
      now: this.now(),
      srtTarget: this.options.srtTarget,
      limits: this.options.limits,
      aiUnavailable: this.aiUnavailable(),
    }
  }

  private addLane(turn: LaneTurn): void {
    this.chat.push({ role: 'lane', turn })
    this.transcript.push({ role: 'lane', text: turn.message, quickReplies: turn.quickReplies, ts: this.iso() })
    if (turn.memoryTopic && !this.topics.includes(turn.memoryTopic)) this.topics.push(turn.memoryTopic)
  }

  private logDistress(record: DistressRecord): void {
    if (this.options.preview) return
    this.distressEvents.push({
      id: this.newId(),
      profileId: this.options.profile.id,
      visitId: this.options.visitId,
      ts: this.iso(),
      level: record.level,
      source: record.source,
      category: record.category,
      personText: record.personText,
      laneAction: describeAction(record.level, record.source),
    })
  }

  private finish(): void {
    if (this.endedAt === null) this.endedAt = this.now()
  }

  private problem(message: string, detail?: unknown): void {
    const text =
      detail === undefined ? undefined : detail instanceof Error ? detail.message : String(detail)
    this.problems.push({ at: this.iso(), message, detail: text?.slice(0, 500) })
  }

  private update(lane: LaneTurn | null, source: SessionUpdate['source']): SessionUpdate {
    if (lane && source === 'ai') this.engagement.push(lane.engagementSignal)
    return {
      phase: this.state.phase,
      lane,
      source: lane ? source : null,
      panel: this.state.paused
        ? caretakerPanel({ name: this.options.caretakerName, phone: this.options.caretakerPhone })
        : null,
      ended: this.state.phase === 'ended',
    }
  }

  private scriptContext() {
    return { preferredName: this.options.profile.preferredName, caretakerName: this.options.caretakerName }
  }

  private iso(): string {
    return new Date(this.now()).toISOString()
  }
}

/**
 * Hold the AI to the decisions the machine already made: practice fields
 * come from the directive, a practice question offers no hints, closing
 * turns are marked as closing, and the AI can never start practice itself.
 */
export function shapeTurn(turn: LaneTurn, directive: Directive): LaneTurn {
  switch (directive.kind) {
    case 'srt-model':
      return { ...turn, track: 'srt', srt: { targetId: directive.targetId, phase: 'model', expected: directive.answer } }
    case 'srt-cue':
      return {
        ...turn,
        track: 'srt',
        srt: { targetId: directive.targetId, phase: 'cue', expected: directive.answer },
        quickReplies: [...CUE_REPLIES],
      }
    case 'srt-affirm':
      return { ...turn, track: 'srt', srt: { targetId: directive.targetId, phase: 'recall', expected: directive.answer } }
    case 'wind-down':
    case 'goodbye':
      return { ...turn, track: 'closing', srt: null }
    default:
      return { ...turn, srt: null, track: turn.track === 'srt' ? 'reminiscence' : turn.track }
  }
}
