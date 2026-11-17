/**
 * Keepsake's data model, written as zod schemas.
 *
 * Every record that gets stored is checked against one of these on the way
 * in and on the way out, so a damaged or hand-edited record can never crash
 * a visit. Each stored record carries `schemaVersion` so future versions can
 * upgrade old data step by step (see `migrations/recordMigrations.ts`).
 *
 * Versions 1 and 2 were the old localStorage shapes. Version 3 is the first
 * IndexedDB shape.
 */
import * as z from 'zod'

export const SCHEMA_VERSION = 3

/** Defaults the caretaker can change in Settings. Verified in Phase 2. */
export const DEFAULT_LANE_MODEL = 'claude-haiku-5-5'
export const DEFAULT_SUMMARY_MODEL = 'claude-sonnet-5-5'

const id = z.string().min(1)
const isoTime = z.string().min(1)
const version = z.number().int().min(1).default(SCHEMA_VERSION)
/** Fields from older versions that have no home in the current shape. */
const legacyBag = z.record(z.string(), z.unknown()).optional()

/* ------------------------------- the person ------------------------------ */

export const PersonSchema = z.object({
  id,
  name: z.string().min(1),
  relationship: z.string().default(''),
  notes: z.string().optional(),
  /** "unknown" until the caretaker says; Lane then treats it with care. */
  status: z.enum(['living', 'deceased', 'unknown']).default('unknown'),
  /** How the caretaker would like Lane to respond when this person comes up. */
  preferredResponse: z.string().optional(),
})

export const LIFE_STORY_SECTIONS = [
  'childhood',
  'hometown',
  'work',
  'family',
  'music',
  'places',
  'hobbies',
  'other',
] as const

export const LifeStoryEntrySchema = z.object({
  id,
  section: z.enum(LIFE_STORY_SECTIONS),
  title: z.string().optional(),
  text: z.string(),
  /** The caretaker's "how to talk about it" note for Lane. */
  howToTalk: z.string().optional(),
  photoId: z.string().optional(),
  source: z.enum(['caretaker', 'migrated', 'lane-noticed']).default('caretaker'),
  createdAt: isoTime,
  updatedAt: isoTime,
})

export const MemoryPromptSchema = z.object({
  id,
  kind: z.enum(['photo', 'music', 'object', 'smell']),
  title: z.string().min(1),
  detail: z.string().optional(),
  artist: z.string().optional(),
  /** Opened only by the caretaker, never inside a visit. */
  link: z.string().optional(),
  photoId: z.string().optional(),
  createdAt: isoTime,
})

export const FavoritesSchema = z.object({
  sports: z.array(z.string()).default([]),
  drinks: z.array(z.string()).default([]),
  foods: z.array(z.string()).default([]),
  shows: z.array(z.string()).default([]),
  hobbies: z.array(z.string()).default([]),
})

export function emptyFavorites(): z.output<typeof FavoritesSchema> {
  return { sports: [], drinks: [], foods: [], shows: [], hobbies: [] }
}

export const PatientProfileSchema = z.object({
  schemaVersion: version,
  id,
  name: z.string().min(1),
  preferredName: z.string().min(1),
  birthYear: z.number().int().min(1900).max(2100).optional(),
  hometown: z.string().optional(),
  lifeStory: z.array(LifeStoryEntrySchema).default([]),
  people: z.array(PersonSchema).default([]),
  memoryPrompts: z.array(MemoryPromptSchema).default([]),
  favorites: FavoritesSchema.default(emptyFavorites),
  /** Absolute: Lane steers away and never says a topic is being avoided. */
  topicsToAvoid: z.array(z.string()).default([]),
  /** "Today, start with this photo": a MemoryPrompt id, cleared after use. */
  startWithPromptId: z.string().optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
  legacy: legacyBag,
})

/** Streaks reward showing up. They are shown to the caretaker only. */
export const ProgressSchema = z.object({
  schemaVersion: version,
  profileId: id,
  currentStreak: z.number().int().min(0).default(0),
  longestStreak: z.number().int().min(0).default(0),
  /** yyyy-mm-dd of the last completed visit, in local time. */
  lastVisitDay: z.string().optional(),
  lastThemeIndex: z.number().int().default(-1),
})

/* --------------------------------- visits -------------------------------- */

export const MOODS = ['happy', 'calm', 'tired', 'worried'] as const
export const MoodSchema = z.enum(MOODS)

export const TurnSchema = z.object({
  role: z.enum(['lane', 'person']),
  text: z.string(),
  quickReplies: z.array(z.string()).optional(),
  ts: isoTime,
})

export const SRTAttemptSchema = z.object({
  id,
  targetId: id,
  ts: isoTime,
  /** model = Lane says the answer; cue = Lane asks; recall = the person answers. */
  phase: z.enum(['model', 'cue', 'recall']),
  intervalIndex: z.number().int().min(0),
  outcome: z.enum(['presented', 'correct', 'incorrect', 'dont-know', 'no-answer']),
  /** True for the first cue of a visit, which is what "learned" counts. */
  firstOfVisit: z.boolean().default(false),
})

/** Plain caregiver language. Never grades memory. */
export const VisitSummarySchema = z.object({
  overview: z.string().optional(),
  highlights: z.array(z.string()).default([]),
  moodArc: z.string().optional(),
  topicsThatSparkedJoy: z.array(z.string()).default([]),
  topicsToRevisit: z.array(z.string()).default([]),
  distressNotes: z.array(z.string()).default([]),
  /** Gentle observations that are not distress (the old "flags"). */
  notes: z.array(z.string()).default([]),
  srtProgress: z.string().optional(),
  engagement: z.number().int().min(1).max(5),
  suggestedNextPrompt: z.string().optional(),
  encouragement: z.string().optional(),
  generatedBy: z.enum(['ai', 'scripted']),
})

export const VisitSchema = z.object({
  schemaVersion: version,
  id,
  profileId: id,
  startedAt: isoTime,
  endedAt: isoTime.optional(),
  mood: MoodSchema.optional(),
  /** The old 1-5 face scale, kept so nothing is lost in migration. */
  legacyMood: z.number().int().min(1).max(5).optional(),
  theme: z.string().optional(),
  transcript: z.array(TurnSchema).default([]),
  summary: VisitSummarySchema.optional(),
  factReinforced: z.string().optional(),
  srtAttempts: z.array(SRTAttemptSchema).default([]),
  durationSec: z.number().min(0).optional(),
  completed: z.boolean().default(false),
  /** Caretaker "preview" runs never count toward streaks or charts. */
  preview: z.boolean().optional(),
  mode: z.enum(['ai', 'scripted']).optional(),
  legacy: legacyBag,
})

/** An interrupted visit, saved so it can be picked up again. */
export const VisitDraftSchema = z.object({
  schemaVersion: version,
  profileId: id,
  visit: VisitSchema,
  stepIndex: z.number().int().min(0).default(0),
  savedAt: isoTime,
})

/* ------------------------ spaced retrieval practice ----------------------- */

export const SRTTargetSchema = z
  .object({
    schemaVersion: version,
    id,
    profileId: id,
    /** The gentle question, e.g. "Who is your helper today?" */
    cue: z.string().default(''),
    /** The single answer, e.g. "Jamie". */
    answer: z.string().min(1),
    /** Why it matters, for the caretaker's own reference. */
    why: z.string().optional(),
    /** Only one target per person may be "active" at a time. */
    status: z.enum(['draft', 'active', 'paused', 'learned']).default('draft'),
    /** First-try successes at the start of consecutive visits to call it learned. */
    learnedAfter: z.number().int().min(1).default(3),
    firstTryStreak: z.number().int().min(0).default(0),
    /** Where the expanding-interval ladder stopped, carried to the next visit. */
    intervalIndex: z.number().int().min(0).default(0),
    lastPracticedAt: isoTime.optional(),
    source: z.enum(['caretaker', 'migrated-fact']).default('caretaker'),
    createdAt: isoTime,
    updatedAt: isoTime,
  })
  .refine((target) => target.status === 'draft' || target.cue.trim().length > 0, {
    message: 'A target needs a cue question before it can be used.',
    path: ['cue'],
  })

/* ------------------------- caretaker-facing records ----------------------- */

export const DistressEventSchema = z.object({
  schemaVersion: version,
  id,
  profileId: id,
  visitId: z.string().optional(),
  ts: isoTime,
  level: z.enum(['mild', 'high']),
  /** Which safety net caught it: the local word screen or Lane's own flag. */
  source: z.enum(['keyword-screen', 'lane']),
  category: z.string().optional(),
  personText: z.string().optional(),
  /** What Lane and the app did, in plain words. */
  laneAction: z.string(),
  acknowledgedAt: isoTime.optional(),
})

export const CaretakerNoteSchema = z.object({
  schemaVersion: version,
  id,
  profileId: id,
  visitId: z.string().optional(),
  text: z.string().min(1),
  createdAt: isoTime,
  updatedAt: isoTime,
})

export const LEARNED_CATEGORIES = [
  'hometown',
  'happyMemory',
  'food',
  'drink',
  'sport',
  'show',
  'hobby',
  'lifeStory',
  'delight',
  'avoid',
] as const

/** Something Lane noticed. Never applied until the caretaker approves it. */
export const LearnedFactSchema = z.object({
  schemaVersion: version,
  id,
  profileId: id,
  category: z.enum(LEARNED_CATEGORIES),
  value: z.string().min(1),
  quote: z.string().optional(),
  sourceVisitId: z.string(),
  visitDate: isoTime,
  status: z.enum(['pending', 'approved', 'dismissed']),
  decidedAt: isoTime.optional(),
})

export const PhotoMetaSchema = z.object({
  schemaVersion: version,
  id,
  profileId: id,
  caption: z.string().default(''),
  mime: z.string().default('image/jpeg'),
  createdAt: isoTime,
})

/** One per device. The API key is only ever stored inside this record. */
export const SETTINGS_ID = 'app'
export const AppSettingsSchema = z.object({
  schemaVersion: version,
  apiKey: z.string().optional(),
  laneModel: z.string().min(1).default(DEFAULT_LANE_MODEL),
  summaryModel: z.string().min(1).default(DEFAULT_SUMMARY_MODEL),
  readAloudEnabled: z.boolean().default(true),
  voiceURI: z.string().optional(),
  textSize: z.enum(['standard', 'large', 'largest']).default('standard'),
  caretakerName: z.string().optional(),
  caretakerPhone: z.string().optional(),
  activeProfileId: z.string().optional(),
  legacy: legacyBag,
})

/* ------------------------------ the registry ------------------------------ */

/** Every kind of record the store can hold, and the schema that guards it. */
export const RECORD_SCHEMAS = {
  profile: PatientProfileSchema,
  progress: ProgressSchema,
  visit: VisitSchema,
  draft: VisitDraftSchema,
  srtTarget: SRTTargetSchema,
  distressEvent: DistressEventSchema,
  note: CaretakerNoteSchema,
  learnedFact: LearnedFactSchema,
  photo: PhotoMetaSchema,
  settings: AppSettingsSchema,
} as const

export type RecordKind = keyof typeof RECORD_SCHEMAS
export const RECORD_KINDS = Object.keys(RECORD_SCHEMAS) as RecordKind[]

export type RecordOf<K extends RecordKind> = z.output<(typeof RECORD_SCHEMAS)[K]>
export type RecordInput<K extends RecordKind> = z.input<(typeof RECORD_SCHEMAS)[K]>

export type Person = z.output<typeof PersonSchema>
export type LifeStoryEntry = z.output<typeof LifeStoryEntrySchema>
export type MemoryPrompt = z.output<typeof MemoryPromptSchema>
export type PatientProfile = RecordOf<'profile'>
export type Progress = RecordOf<'progress'>
export type Mood = z.output<typeof MoodSchema>
export type Turn = z.output<typeof TurnSchema>
export type SRTAttempt = z.output<typeof SRTAttemptSchema>
export type VisitSummary = z.output<typeof VisitSummarySchema>
export type Visit = RecordOf<'visit'>
export type VisitDraft = RecordOf<'draft'>
export type SRTTarget = RecordOf<'srtTarget'>
export type DistressEvent = RecordOf<'distressEvent'>
export type CaretakerNote = RecordOf<'note'>
export type LearnedFact = RecordOf<'learnedFact'>
export type PhotoMeta = RecordOf<'photo'>
export type AppSettings = RecordOf<'settings'>

/** The storage id of a record. Some kinds are keyed by their profile. */
export function recordId(kind: RecordKind, value: Record<string, unknown>): string {
  if (kind === 'settings') return SETTINGS_ID
  if (kind === 'progress' || kind === 'draft') return String(value.profileId)
  return String(value.id)
}

/** Which person a record belongs to, so deleting a profile removes it all. */
export function recordProfileId(
  kind: RecordKind,
  value: Record<string, unknown>
): string | undefined {
  if (kind === 'settings') return undefined
  if (kind === 'profile') return String(value.id)
  return typeof value.profileId === 'string' ? value.profileId : undefined
}
