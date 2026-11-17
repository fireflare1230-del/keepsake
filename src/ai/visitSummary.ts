/**
 * The end-of-visit summary the AI writes for the caretaker.
 *
 * Like LaneTurn, the shape exists twice: a JSON schema for the AI service
 * and a strict zod check on our side. The summary describes the visit in
 * plain caregiver language. It never grades memory and never gives medical
 * advice; the prompt in `src/lane/` says so, and this file keeps the shape.
 */
import * as z from 'zod'
import type { VisitSummary } from '../data/schemas'

const line = z.string().trim().min(1).max(300)
const shortList = (max: number) =>
  z
    .array(z.string())
    .transform((items) => items.map((item) => item.trim()).filter(Boolean).slice(0, max))
    .pipe(z.array(line))

export const AiVisitSummarySchema = z.object({
  overview: z.string().trim().min(1).max(600),
  highlights: shortList(3),
  moodArc: z.string().trim().min(1).max(300),
  topicsThatSparkedJoy: shortList(6),
  topicsToRevisit: shortList(6),
  distressNotes: shortList(6),
  srtProgress: z.string().trim().max(300).nullable(),
  engagement: z.number().int().min(1).max(5),
  suggestedNextPrompt: z.string().trim().max(300).nullable(),
})

export type AiVisitSummary = z.output<typeof AiVisitSummarySchema>

const stringList = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  description,
})
const nullableString = (description: string) => ({
  anyOf: [{ type: 'string', description }, { type: 'null' }],
})

export const VISIT_SUMMARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'overview',
    'highlights',
    'moodArc',
    'topicsThatSparkedJoy',
    'topicsToRevisit',
    'distressNotes',
    'srtProgress',
    'engagement',
    'suggestedNextPrompt',
  ],
  properties: {
    overview: { type: 'string', description: 'Two or three plain sentences about how the visit went.' },
    highlights: stringList('Up to 3 warm moments from the visit, one short sentence each.'),
    moodArc: { type: 'string', description: 'One sentence on how their mood moved through the visit.' },
    topicsThatSparkedJoy: stringList('Short topic names that brought warmth or energy. May be empty.'),
    topicsToRevisit: stringList('Short topic names worth returning to next time. May be empty.'),
    distressNotes: stringList(
      'Plain notes on any worry, sadness, or discomfort, and what helped. Empty when there was none.'
    ),
    srtProgress: nullableString(
      'One sentence on how the practice question went, without grading. null if there was none.'
    ),
    engagement: {
      type: 'integer',
      enum: [1, 2, 3, 4, 5],
      description: 'Overall engagement, 1 (very quiet) to 5 (lively).',
    },
    suggestedNextPrompt: nullableString('One gentle idea to open the next visit with, or null.'),
  },
} as const

/** Check a summary from the AI. Returns a valid summary or throws (a ZodError). */
export function parseAiVisitSummary(raw: unknown): AiVisitSummary {
  return AiVisitSummarySchema.parse(raw)
}

/** The summary in the shape the data layer stores with the visit. */
export function toStoredSummary(summary: AiVisitSummary): VisitSummary {
  return {
    overview: summary.overview,
    highlights: summary.highlights,
    moodArc: summary.moodArc,
    topicsThatSparkedJoy: summary.topicsThatSparkedJoy,
    topicsToRevisit: summary.topicsToRevisit,
    distressNotes: summary.distressNotes,
    notes: [],
    srtProgress: summary.srtProgress ?? undefined,
    engagement: summary.engagement,
    suggestedNextPrompt: summary.suggestedNextPrompt ?? undefined,
    generatedBy: 'ai',
  }
}
