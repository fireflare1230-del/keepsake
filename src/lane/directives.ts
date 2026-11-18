/**
 * Directives: the small set of stage directions the app can give Lane.
 *
 * The state machine decides WHAT should happen next (acknowledge the mood,
 * ask the practice question, start winding down). A directive carries that
 * decision; `systemPrompt.ts` turns it into an `<app_note>` for the AI, and
 * `scripts.ts` turns it into a safe scripted line when the AI is unavailable.
 */
import type { Mood } from '../data/schemas'
import type { SafetyCategory } from './safety'

export type ClosingReason =
  | 'person-asked'
  | 'time'
  | 'turns'
  | 'low-engagement'
  | 'lane'
  | 'caretaker'
  | 'ai-unavailable'

export type Directive =
  /** First AI turn: respond to how the person said they feel. */
  | { kind: 'mood'; mood: Mood | null }
  /** Ordinary conversation. `gentle` after any upset earlier in the visit. */
  | { kind: 'memories'; gentle: boolean }
  /** The local safety screen saw mild upset in what the person just said. */
  | { kind: 'comfort'; category?: SafetyCategory }
  /** Practice: say the answer. `afterMiss` when they did not have it. */
  | { kind: 'srt-model'; targetId: string; answer: string; afterMiss: boolean }
  /** Practice: ask the question. */
  | { kind: 'srt-cue'; targetId: string; cue: string; answer: string; firstOfVisit: boolean }
  /** Practice: they had it. Affirm, then back to conversation. */
  | { kind: 'srt-affirm'; targetId: string; answer: string }
  | { kind: 'wind-down'; reason: ClosingReason }
  | { kind: 'goodbye' }
  /** The caretaker checked in after a pause and the visit continues. */
  | { kind: 'resume' }
