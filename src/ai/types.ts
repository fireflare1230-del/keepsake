/**
 * The AiProvider interface: the only thing screens and the Lane engine know
 * about "the AI". Today it is filled by `DirectBrowserProvider` (the browser
 * calls Anthropic with the caretaker's own key). Later a `ProxyProvider`
 * (our own server) can replace it without touching any screen.
 *
 * This folder knows the wire format and nothing about Lane's wording.
 * `src/lane/` writes the prompts and passes them in as plain text.
 */
import type { VisitSummary } from '../data/schemas'
import type { AiError } from './errors'
import type { LaneTurn } from './laneTurn'

/**
 * One entry in this visit's conversation, oldest first.
 *  - `person`: what the person said or tapped.
 *  - `lane`:   what Lane replied (the full turn, so it can be re-sent exactly).
 *  - `app`:    a stage direction from the app itself, such as "the visit is
 *              starting" or "offer the practice question now". Never shown.
 */
export type ChatTurn =
  | { role: 'person'; text: string }
  | { role: 'app'; text: string }
  | { role: 'lane'; turn: LaneTurn }

export interface ChatContext {
  /** Lane's rules. The same text for everyone, on every turn. */
  instructions: string
  /**
   * This person's profile and short summaries of earlier visits. Must not
   * change during a visit: together with `instructions` it is the cached
   * prefix that makes every turn after the first cheap.
   */
  profile: string
  /** This visit only. Append-only: never edit or reorder earlier turns. */
  turns: ChatTurn[]
  signal?: AbortSignal
}

export interface SummaryRequest {
  /** How to write the summary (from `src/lane/`). */
  instructions: string
  /** The visit as plain text: mood, transcript, practice attempts, events. */
  visitText: string
  signal?: AbortSignal
}

export interface KeyTestResult {
  ok: boolean
  /** Plain English for the caretaker. */
  message: string
}

export interface AiProvider {
  /** Lane's next reply. Throws `AiError`; see `safeChatTurn` for a version that never throws. */
  chatTurn(context: ChatContext): Promise<LaneTurn>
  /** The caretaker's end-of-visit summary. Throws `AiError`. */
  summarizeVisit(request: SummaryRequest): Promise<VisitSummary>
  /** Check that the key and the chosen model work. Never throws. */
  testKey(): Promise<KeyTestResult>
}

/** The result of `safeChatTurn`: always something calm to show. */
export interface ChatOutcome {
  turn: LaneTurn
  /** `fallback` means the AI could not answer and a safe canned line is shown. */
  source: 'ai' | 'fallback'
  /** Present on a fallback: the detail, for the caretaker only. */
  problem?: AiError
}
