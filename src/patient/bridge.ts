/**
 * Glue between the new Lane engine and the screens that still use the old
 * storage (dashboard, visit log, streaks). Pure functions, no storage.
 *
 * When Phase 5 moves the caretaker area to the encrypted store, this file
 * goes away and visits are saved as the new records directly.
 */
import type { Mood, VisitSummary as NewSummary } from '../data/schemas'
import type { VisitResult } from '../lane'
import type { Message, Visit as OldVisit, VisitSummary as OldSummary } from '../types'

/** The old dashboard charts mood on a 1-5 scale. */
export const MOOD_TO_SCALE: Record<Mood, number> = {
  happy: 5,
  calm: 4,
  tired: 2,
  worried: 1,
}

/** The heading the old visit log shows for a visit. */
export function themeFor(topics: string[]): string {
  const first = topics[0]?.trim()
  if (!first) return 'A visit with Lane'
  return first.charAt(0).toUpperCase() + first.slice(1)
}

export function toOldVisit(result: VisitResult): OldVisit {
  const { visit } = result
  const transcript: Message[] = (visit.transcript ?? []).map((turn) => ({
    role: turn.role === 'lane' ? 'lane' : 'patient',
    text: turn.text,
    suggestions: turn.quickReplies,
    ts: turn.ts,
  }))
  return {
    id: visit.id,
    profileId: visit.profileId,
    date: visit.startedAt,
    mood: visit.mood ? MOOD_TO_SCALE[visit.mood] : undefined,
    theme: themeFor(result.topics),
    transcript,
    durationSec: visit.durationSec,
    completed: visit.completed ?? false,
    preview: visit.preview,
    mode: visit.mode,
  }
}

export function toOldSummary(summary: NewSummary): OldSummary {
  return {
    summary: summary.overview ?? summary.highlights[0] ?? 'A gentle visit with Lane.',
    engagement: summary.engagement,
    highlights: summary.highlights,
    flags: [...summary.distressNotes, ...summary.notes],
    encouragement: summary.encouragement ?? '',
    generatedBy: summary.generatedBy,
  }
}
