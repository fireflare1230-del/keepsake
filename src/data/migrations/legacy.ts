/**
 * Upgrading data from the old app (v1 and v2, stored in localStorage) to the
 * current records. Pure functions: nothing here reads or writes storage
 * except `readLegacySnapshot`, which only reads.
 *
 * The promise is "lossless": every piece of text the caretaker typed and
 * every visit must still exist afterwards. Where the new shape has no field
 * for something, it is kept in that record's `legacy` bag instead of dropped.
 *
 * Old keys:
 *   keepsake:schemaVersion        1 or 2
 *   keepsake:profiles             Profile[]
 *   keepsake:visits:<profileId>   Visit[]
 *   keepsake:progress:<profileId> streak + theme rotation
 *   keepsake:draft:<profileId>    interrupted visit
 *   keepsake:learned:<profileId>  "Lane noticed" queue
 *   keepsake:settings             API key, model, PIN hash, voice
 *   keepsake:app                  active profile
 */
import {
  RECORD_SCHEMAS,
  SCHEMA_VERSION,
  type Mood,
  type RecordKind,
  type RecordOf as RecordOutput,
} from '../schemas'
import type { SaveItem } from '../store'

export const LEGACY_PREFIX = 'keepsake:'
/** The old "try the demo" sample person. It is sample data, not the family's. */
export const LEGACY_DEMO_PROFILE_ID = 'demo-walter'

type Obj = Record<string, unknown>
type ReadableStorage = Pick<Storage, 'getItem' | 'key' | 'length'>

export interface LegacySnapshot {
  schemaVersion: number
  profiles: unknown[]
  visits: Record<string, unknown[]>
  progress: Record<string, unknown>
  drafts: Record<string, unknown>
  learned: Record<string, unknown[]>
  settings?: unknown
  app?: unknown
}

export interface MigrationReport {
  fromVersion: number
  counts: Partial<Record<RecordKind, number>>
  /** Plain-English lines about anything that could not be carried over. */
  skipped: string[]
}

export interface MigrationResult {
  items: SaveItem[]
  /** The old PIN hash, used once to turn the old PIN into the new key. */
  legacyPinHash?: string
  report: MigrationReport
}

/* ------------------------------ small helpers ----------------------------- */

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const text = (v: unknown): string | undefined => {
  const s = str(v)
  return s && s.trim() ? s : undefined
}
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/**
 * Like `strList`, but whatever it would drop is kept in `extra`: non-text items
 * of a list under `nonText_<key>`, or a value that is not a list at all under
 * `rawKey` (unless something is already kept there). Returns the text items.
 */
function strListKeeping(v: unknown, key: string, extra: Obj, rawKey: string = key): string[] {
  if (Array.isArray(v)) {
    const odd = v.filter((x) => typeof x !== 'string')
    if (odd.length) extra[`nonText_${key}`] = odd
    return v.filter((x): x is string => typeof x === 'string')
  }
  if (v !== undefined && v !== null && extra[rawKey] === undefined) extra[rawKey] = v
  return []
}

/** Everything in `source` whose key is not in `known`, or undefined if none. */
function leftovers(source: Obj, known: string[], extra: Obj = {}): Obj | undefined {
  const bag: Obj = { ...extra }
  for (const [key, value] of Object.entries(source)) {
    if (!known.includes(key) && value !== undefined) bag[key] = value
  }
  return Object.keys(bag).length ? bag : undefined
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/* ------------------------------ reading old data -------------------------- */

/** Read the old localStorage data. Returns null when there is none. */
export function readLegacySnapshot(storage: ReadableStorage): LegacySnapshot | null {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith(LEGACY_PREFIX)) keys.push(key)
  }
  if (!keys.length) return null

  const read = (key: string) => parseJson(storage.getItem(key))
  const byProfile = (prefix: string) => {
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      if (key.startsWith(prefix)) out[key.slice(prefix.length)] = read(key)
    }
    return out
  }
  const lists = (prefix: string) =>
    Object.fromEntries(Object.entries(byProfile(prefix)).map(([id, v]) => [id, list(v)]))

  const snapshot: LegacySnapshot = {
    schemaVersion: Number(read('keepsake:schemaVersion')) || 1,
    profiles: list(read('keepsake:profiles')),
    visits: lists('keepsake:visits:'),
    progress: byProfile('keepsake:progress:'),
    drafts: byProfile('keepsake:draft:'),
    learned: lists('keepsake:learned:'),
    settings: read('keepsake:settings'),
    app: read('keepsake:app'),
  }
  const hasData =
    snapshot.profiles.length > 0 ||
    isObj(snapshot.settings) ||
    Object.keys(snapshot.visits).length > 0
  return hasData ? snapshot : null
}

/** An old backup file (made by Settings → "Download backup") as a snapshot. */
export function legacySnapshotFromBackup(file: unknown): LegacySnapshot | null {
  if (!isObj(file) || file.app !== 'keepsake' || !Array.isArray(file.profiles)) return null
  const group = (v: unknown) =>
    Object.fromEntries(Object.entries(isObj(v) ? v : {}).map(([id, items]) => [id, list(items)]))
  return {
    schemaVersion: Number(file.schemaVersion) || 1,
    profiles: file.profiles,
    visits: group(file.visits),
    progress: isObj(file.progress) ? file.progress : {},
    drafts: {},
    learned: group(file.learned),
    settings: file.settings,
  }
}

/** The snapshot as an old-format backup file, offered before any cleanup. */
export function legacySnapshotToBackup(snapshot: LegacySnapshot, exportedAt: string): Obj {
  const settings = isObj(snapshot.settings) ? { ...snapshot.settings } : {}
  delete settings.apiKey
  delete settings.pinHash
  return {
    app: 'keepsake',
    schemaVersion: snapshot.schemaVersion,
    exportedAt,
    profiles: snapshot.profiles,
    visits: snapshot.visits,
    progress: snapshot.progress,
    learned: snapshot.learned,
    settings,
  }
}

/* ------------------------------- transforms ------------------------------- */

/** Old five-face scale to the four moods. The old number is kept as well. */
export function moodFromLegacy(value: unknown): Mood | undefined {
  if (value === 5 || value === 4) return 'happy'
  if (value === 3) return 'calm'
  if (value === 2) return 'tired'
  if (value === 1) return 'worried'
  return undefined
}

const PROFILE_KEYS = [
  'id',
  'name',
  'preferredName',
  'birthYear',
  'hometown',
  'happyMemory',
  'family',
  'favoriteMusic',
  'favorites',
  'lifeStory',
  'topicsToAvoid',
  'factsToReinforce',
  'createdAt',
  'updatedAt',
]

const FAMILY_KEYS = ['id', 'name', 'relationship', 'notes']
const MUSIC_KEYS = ['id', 'title', 'youtubeUrl', 'videoId']
const TURN_KEYS = ['role', 'text', 'suggestions', 'ts']

function migrateProfile(
  raw: unknown,
  now: string
): { profile: Obj; targets: Obj[]; notes: string[] } | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const preferredName = text(raw.preferredName) ?? text(raw.name)
  if (!id || !preferredName) return null

  const createdAt = text(raw.createdAt) ?? now
  const updatedAt = text(raw.updatedAt) ?? createdAt
  const extra: Obj = {}

  const year = Number(raw.birthYear)
  const birthYear = Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : undefined
  if (raw.birthYear !== undefined && birthYear === undefined) extra.birthYear = raw.birthYear

  const unreadableFamily: unknown[] = []
  const familyExtraFields: Obj[] = []
  const people = list(raw.family).flatMap((entry, index) => {
    if (!isObj(entry) || !text(entry.name)) {
      unreadableFamily.push(entry)
      return []
    }
    const oddValues: Obj = {}
    if (entry.relationship !== undefined && str(entry.relationship) === undefined) {
      oddValues.relationship = entry.relationship
    }
    if (entry.notes !== undefined && str(entry.notes) === undefined) oddValues.notes = entry.notes
    const rest = leftovers(entry, FAMILY_KEYS, oddValues)
    if (rest) familyExtraFields.push({ index, ...rest })
    return [
      {
        id: text(entry.id) ?? `${id}-person-${index}`,
        name: entry.name,
        relationship: str(entry.relationship) ?? '',
        notes: text(entry.notes),
        status: 'unknown',
      },
    ]
  })

  // Songs become memory prompts. The link is only ever opened by the caretaker.
  const unreadableMusic: unknown[] = []
  const musicExtraFields: Obj[] = []
  const memoryPrompts = list(raw.favoriteMusic).flatMap((entry, index) => {
    const videoId = isObj(entry) ? text(entry.videoId) : undefined
    const link = isObj(entry)
      ? (text(entry.youtubeUrl) ?? (videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined))
      : undefined
    const title = isObj(entry) ? (text(entry.title) ?? link) : undefined
    if (!isObj(entry) || !title) {
      unreadableMusic.push(entry)
      return []
    }
    const rest = leftovers(entry, MUSIC_KEYS)
    if (rest) musicExtraFields.push({ index, ...rest })
    return [
      {
        id: text(entry.id) ?? `${id}-song-${index}`,
        kind: 'music',
        title,
        link,
        // Keep the old video id when the link alone would not show it.
        detail: videoId && link && !link.includes(videoId) ? `YouTube video ${videoId}` : undefined,
        createdAt,
      },
    ]
  })

  const lifeStory: Obj[] = []
  const story = (suffix: string, title: string, value: unknown) => {
    const body = text(value)
    if (!body) return
    lifeStory.push({
      id: `${id}-${suffix}`,
      section: 'other',
      title,
      text: body,
      source: 'migrated',
      createdAt,
      updatedAt,
    })
  }
  story('happy-memory', 'Something they like talking about', raw.happyMemory)
  story('life-story', 'Life story notes', raw.lifeStory)

  const favoritesRaw = isObj(raw.favorites) ? raw.favorites : {}
  const favoriteKeys = ['sports', 'drinks', 'foods', 'shows', 'hobbies']
  const favoritesNotLists: Obj = {}
  const favorites = Object.fromEntries(
    favoriteKeys.map((key) => {
      const value = favoritesRaw[key]
      if (Array.isArray(value)) return [key, strListKeeping(value, `favorites_${key}`, extra)]
      if (value !== undefined && value !== null) favoritesNotLists[key] = value
      return [key, []]
    })
  )
  const otherFavorites = leftovers(favoritesRaw, favoriteKeys, favoritesNotLists)
  if (otherFavorites) extra.favorites = otherFavorites
  // A favorites value that is not even an object (for example plain text).
  if (raw.favorites !== undefined && raw.favorites !== null && !isObj(raw.favorites)) {
    extra.favorites = raw.favorites
  }

  const topicsToAvoid = strListKeeping(raw.topicsToAvoid, 'topicsToAvoid', extra)

  // Each old "gentle fact" becomes a draft practice target. It stays switched
  // off until the caretaker writes a cue question for it.
  const targets = strListKeeping(raw.factsToReinforce, 'factsToReinforce', extra)
    .filter((fact) => fact.trim())
    .map((fact, index) => ({
      id: `${id}-fact-${index}`,
      profileId: id,
      cue: '',
      answer: fact,
      status: 'draft',
      source: 'migrated-fact',
      createdAt,
      updatedAt,
    }))

  if (unreadableFamily.length) extra.unreadableFamily = unreadableFamily
  if (familyExtraFields.length) extra.familyExtraFields = familyExtraFields
  if (unreadableMusic.length) extra.unreadableMusic = unreadableMusic
  if (musicExtraFields.length) extra.musicExtraFields = musicExtraFields

  const notes: string[] = []
  const note = (condition: boolean, line: string) => {
    if (condition) notes.push(line)
  }
  note(
    unreadableFamily.length > 0,
    `Some family entries for ${preferredName} could not be read and were kept as notes.`
  )
  note(
    familyExtraFields.length > 0,
    `Some details on a family member for ${preferredName} were kept as notes because they did not fit.`
  )
  note(
    unreadableMusic.length > 0,
    `Some songs for ${preferredName} could not be read and were kept as notes.`
  )
  note(
    musicExtraFields.length > 0,
    `Some details on a song for ${preferredName} were kept as notes because they did not fit.`
  )
  note(
    Object.keys(extra).some((k) => k.startsWith('nonText_')) ||
      [raw.topicsToAvoid, raw.factsToReinforce, ...Object.values(favoritesNotLists)].some(
        (v) => v !== undefined && v !== null && !Array.isArray(v)
      ),
    `Some list items for ${preferredName} were not plain text and were kept as notes.`
  )

  return {
    notes,
    profile: {
      id,
      name: text(raw.name) ?? preferredName,
      preferredName,
      birthYear,
      hometown: text(raw.hometown),
      lifeStory,
      people,
      memoryPrompts,
      favorites,
      topicsToAvoid,
      createdAt,
      updatedAt,
      legacy: leftovers(raw, PROFILE_KEYS, extra),
    },
    targets,
  }
}

/**
 * A live bridge for screens that still read the old storage: one old profile
 * in the new `PatientProfile` shape, using exactly the migration's mapping.
 * Nothing is saved. Returns null when the old record cannot be read.
 */
export function legacyProfileForLane(raw: unknown, now: string): RecordOutput<'profile'> | null {
  const migrated = migrateProfile(raw, now)
  if (!migrated) return null
  const parsed = RECORD_SCHEMAS.profile.safeParse(migrated.profile)
  return parsed.success ? parsed.data : null
}

const VISIT_KEYS = [
  'id',
  'profileId',
  'date',
  'mood',
  'theme',
  'transcript',
  'summary',
  'factReinforced',
  'durationSec',
  'completed',
  'preview',
  'mode',
]
const SUMMARY_KEYS = ['summary', 'engagement', 'highlights', 'flags', 'encouragement', 'generatedBy']

function migrateSummary(raw: unknown, extra: Obj): Obj | undefined {
  if (!isObj(raw)) return undefined
  const engagement = Math.round(Number(raw.engagement))
  const rest = leftovers(raw, SUMMARY_KEYS)
  if (rest) extra.summary = rest
  return {
    overview: text(raw.summary),
    engagement: Number.isFinite(engagement) ? Math.max(1, Math.min(5, engagement)) : 3,
    highlights: strList(raw.highlights),
    notes: strList(raw.flags),
    encouragement: text(raw.encouragement),
    generatedBy: raw.generatedBy === 'ai' ? 'ai' : 'scripted',
  }
}

function migrateVisit(
  raw: unknown,
  fallbackProfileId: string,
  now: string
): { visit: Obj; notes: string[] } | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const extra: Obj = {}

  const legacyMood =
    Number.isInteger(raw.mood) && Number(raw.mood) >= 1 && Number(raw.mood) <= 5
      ? Number(raw.mood)
      : undefined
  if (raw.mood !== undefined && legacyMood === undefined) extra.mood = raw.mood

  const startedAt = text(raw.date) ?? now
  // Anything in the transcript that cannot become a turn is kept, not dropped.
  if (raw.transcript !== undefined && !Array.isArray(raw.transcript)) {
    extra.transcript = raw.transcript
  }
  const unreadableTurns: unknown[] = []
  const turnRoles: Obj[] = []
  const turnExtraFields: Obj[] = []
  const transcript = list(raw.transcript).flatMap((turn, index) => {
    if (!isObj(turn) || typeof turn.text !== 'string') {
      unreadableTurns.push(turn)
      return []
    }
    // 'patient' was the old name for the person (and 'user' an early alias), so
    // those need no note.
    const knownRoles = ['lane', 'patient', 'person', 'user']
    if (turn.role !== undefined && !(typeof turn.role === 'string' && knownRoles.includes(turn.role))) {
      turnRoles.push({ index, role: turn.role })
    }
    const chips = strList(turn.suggestions)
    const oddTurn: Obj = {}
    if (Array.isArray(turn.suggestions)) {
      const odd = turn.suggestions.filter((x) => typeof x !== 'string')
      if (odd.length) oddTurn.nonTextSuggestions = odd
    } else if (turn.suggestions !== undefined && turn.suggestions !== null) {
      oddTurn.suggestions = turn.suggestions
    }
    const restOfTurn = leftovers(turn, TURN_KEYS, oddTurn)
    if (restOfTurn) turnExtraFields.push({ index, ...restOfTurn })
    return [
      {
        role: turn.role === 'lane' ? 'lane' : 'person',
        text: turn.text,
        quickReplies: Array.isArray(turn.suggestions) ? chips : undefined,
        ts: text(turn.ts) ?? startedAt,
      },
    ]
  })

  if (unreadableTurns.length) extra.unreadableTurns = unreadableTurns
  if (turnRoles.length) extra.turnRoles = turnRoles
  if (turnExtraFields.length) extra.turnExtraFields = turnExtraFields

  const notes: string[] = []
  const when = `the visit on ${startedAt.slice(0, 10)}`
  if (turnRoles.length) {
    notes.push(`Some speaker labels in ${when} were kept as notes because they did not fit.`)
  }
  if (turnExtraFields.length) {
    notes.push(`Some details on messages in ${when} were kept as notes because they did not fit.`)
  }

  const duration = Number(raw.durationSec)
  const visit: Obj = {
    id,
    profileId: text(raw.profileId) ?? fallbackProfileId,
    startedAt,
    mood: moodFromLegacy(legacyMood),
    legacyMood,
    theme: text(raw.theme),
    transcript,
    summary: migrateSummary(raw.summary, extra),
    factReinforced: text(raw.factReinforced),
    durationSec: Number.isFinite(duration) && duration >= 0 ? duration : undefined,
    completed: raw.completed === true,
    preview: raw.preview === true ? true : undefined,
    mode: raw.mode === 'ai' || raw.mode === 'scripted' ? raw.mode : undefined,
    legacy: leftovers(raw, VISIT_KEYS, extra),
  }
  return { visit, notes }
}

/* ------------------------------- the migration ---------------------------- */

/**
 * Turn an old snapshot into current records. Every record is checked against
 * its schema; anything that cannot be carried over is named in the report.
 */
export function migrateLegacy(
  snapshot: LegacySnapshot,
  now: string = new Date().toISOString()
): MigrationResult {
  const items: SaveItem[] = []
  const report: MigrationReport = { fromVersion: snapshot.schemaVersion, counts: {}, skipped: [] }
  // Old data that fits no record. It is carried along inside the (encrypted)
  // settings record instead of being dropped, so nothing typed is ever lost.
  const unreadable: Obj[] = []

  const add = (kind: RecordKind, value: Obj, label: string): boolean => {
    const result = RECORD_SCHEMAS[kind].safeParse({ ...value, schemaVersion: SCHEMA_VERSION })
    if (!result.success) {
      report.skipped.push(`${label} could not be read (${result.error.issues[0]?.message ?? 'unknown problem'}).`)
      unreadable.push({ what: label, value })
      return false
    }
    items.push({ kind, value: result.data } as SaveItem)
    report.counts[kind] = (report.counts[kind] ?? 0) + 1
    return true
  }

  const profileIds: string[] = []
  snapshot.profiles.forEach((raw, index) => {
    if (isObj(raw) && raw.id === LEGACY_DEMO_PROFILE_ID) {
      report.skipped.push('The sample person from "Try the demo" was left behind. It is sample data.')
      return
    }
    const migrated = migrateProfile(raw, now)
    if (!migrated) {
      report.skipped.push(`Profile ${index + 1} had no name or id and could not be read.`)
      if (raw !== undefined && raw !== null) unreadable.push({ what: 'A profile', value: raw })
      return
    }
    const id = String(migrated.profile.id)
    if (!add('profile', migrated.profile, `The profile for ${migrated.profile.preferredName}`)) return
    profileIds.push(id)
    report.skipped.push(...migrated.notes)
    migrated.targets.forEach((target) => add('srtTarget', target, `A gentle fact for ${migrated.profile.preferredName}`))
  })

  for (const profileId of profileIds) {
    list(snapshot.visits[profileId]).forEach((raw, index) => {
      const migrated = migrateVisit(raw, profileId, now)
      if (!migrated) {
        report.skipped.push(`Visit ${index + 1} for ${profileId} had no id and could not be read.`)
        if (raw !== undefined && raw !== null) unreadable.push({ what: 'A visit', value: raw })
      } else {
        const { visit } = migrated
        report.skipped.push(...migrated.notes)
        add('visit', { ...visit, profileId }, `A visit on ${String(visit.startedAt).slice(0, 10)}`)
      }
    })

    const progress = snapshot.progress[profileId]
    if (isObj(progress)) {
      add(
        'progress',
        {
          profileId,
          currentStreak: Math.max(0, Math.round(Number(progress.currentStreak)) || 0),
          longestStreak: Math.max(0, Math.round(Number(progress.longestStreak)) || 0),
          lastVisitDay: text(progress.lastVisitDate),
          lastThemeIndex: Number.isInteger(progress.lastThemeIndex) ? progress.lastThemeIndex : -1,
        },
        'The visit streak'
      )
    }

    const draft = snapshot.drafts[profileId]
    if (isObj(draft)) {
      const migrated = migrateVisit(draft.visit, profileId, now)
      if (migrated) {
        report.skipped.push(...migrated.notes)
        add(
          'draft',
          {
            profileId,
            visit: { ...migrated.visit, profileId, schemaVersion: SCHEMA_VERSION },
            stepIndex: Math.max(0, Math.round(Number(draft.stepIndex)) || 0),
            savedAt: text(draft.savedAt) ?? now,
          },
          'An unfinished visit'
        )
      } else {
        report.skipped.push('An unfinished visit could not be read.')
        unreadable.push({ what: 'An unfinished visit', value: draft })
      }
    }

    list(snapshot.learned[profileId]).forEach((raw) => {
      if (isObj(raw)) add('learnedFact', { ...raw, profileId }, 'Something Lane noticed')
      else if (raw !== undefined && raw !== null) {
        report.skipped.push('Something Lane noticed could not be read.')
        unreadable.push({ what: 'Something Lane noticed', value: raw })
      }
    })
  }

  const orphanIds = Object.keys(snapshot.visits).filter(
    (id) => !profileIds.includes(id) && id !== LEGACY_DEMO_PROFILE_ID && snapshot.visits[id].length
  )
  for (const id of orphanIds) {
    report.skipped.push(`Visits for a deleted profile (${id}) were left behind.`)
    unreadable.push({ what: 'Visits with no profile', value: { profileId: id, visits: snapshot.visits[id] } })
  }

  let legacyPinHash: string | undefined
  if (isObj(snapshot.settings) || isObj(snapshot.app) || unreadable.length) {
    const settings = isObj(snapshot.settings) ? snapshot.settings : {}
    const app = isObj(snapshot.app) ? snapshot.app : {}
    legacyPinHash = text(settings.pinHash)
    const active = text(app.activeProfileId)
    // The old model names are retired; the choice is kept only for reference.
    const extra: Obj = settings.model !== undefined ? { model: settings.model } : {}
    if (unreadable.length) extra.unreadable = unreadable
    add(
      'settings',
      {
        apiKey: text(settings.apiKey),
        readAloudEnabled: settings.readAloudEnabled !== false,
        voiceURI: text(settings.voiceURI),
        activeProfileId: active && profileIds.includes(active) ? active : profileIds[0],
        legacy: leftovers(settings, ['apiKey', 'model', 'pinHash', 'readAloudEnabled', 'voiceURI'], extra),
      },
      'The settings'
    )
  }

  return { items, legacyPinHash, report }
}

/* -------------------------------- old PIN --------------------------------- */

const LEGACY_PIN_SALT = 'keepsake-pin-v1:'

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return 'fnv-' + hash.toString(16).padStart(8, '0')
}

/** Does this PIN match the hash the old app stored? (SHA-256, or FNV fallback.) */
export async function verifyLegacyPin(pin: string, storedHash: string): Promise<boolean> {
  const salted = LEGACY_PIN_SALT + pin
  if (storedHash.startsWith('fnv-')) return fnv1aHex(salted) === storedHash
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salted))
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return hex === storedHash
}
