// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  damagedStorage,
  fakeStorage,
  FAKE_API_KEY,
  FAKE_PIN,
  legacyBackupFile,
  legacyV1Storage,
  legacyV2Storage,
  waltProfile,
  waltVisits,
  WALT_ID,
} from '../../test/fixtures/legacy'
import { RECORD_SCHEMAS, type RecordKind } from '../schemas'
import type { SaveItem } from '../store'
import {
  LEGACY_DEMO_PROFILE_ID,
  legacySnapshotFromBackup,
  legacySnapshotToBackup,
  migrateLegacy,
  readLegacySnapshot,
  verifyLegacyPin,
  type LegacySnapshot,
} from './legacy'

// src/test/setup.ts clears these after each test; the node environment has none.
vi.stubGlobal('localStorage', { clear: () => undefined })
vi.stubGlobal('sessionStorage', { clear: () => undefined })

const NOW = '2025-01-01T00:00:00.000Z'

function snapshotOf(entries: Record<string, string>): LegacySnapshot {
  const snapshot = readLegacySnapshot(fakeStorage(entries))
  if (!snapshot) throw new Error('fixture should produce a snapshot')
  return snapshot
}

function ofKind(items: SaveItem[], kind: RecordKind): Record<string, unknown>[] {
  return items.filter((i) => i.kind === kind).map((i) => i.value as Record<string, unknown>)
}

describe('readLegacySnapshot', () => {
  it('returns null for empty storage', () => {
    expect(readLegacySnapshot(fakeStorage({}))).toBeNull()
  })

  it('returns null when only unrelated keys exist', () => {
    expect(readLegacySnapshot(fakeStorage({ theme: 'dark', 'other:profiles': '[]' }))).toBeNull()
  })

  it('reads the v2 fixture into the right groups', () => {
    const snap = snapshotOf(legacyV2Storage())
    expect(snap.schemaVersion).toBe(2)
    expect(snap.profiles).toHaveLength(2)
    expect(snap.visits[WALT_ID]).toHaveLength(5)
    expect(snap.progress[WALT_ID]).toMatchObject({ currentStreak: 3 })
    expect(snap.drafts[WALT_ID]).toMatchObject({ stepIndex: 2 })
    expect(snap.learned[WALT_ID]).toHaveLength(2)
    expect(snap.settings).toMatchObject({ apiKey: FAKE_API_KEY })
    expect(snap.app).toMatchObject({ activeProfileId: WALT_ID })
  })

  it('ignores invalid JSON without throwing', () => {
    const snap = snapshotOf(damagedStorage())
    expect(snap.progress['profile-good']).toBeUndefined()
    expect(snap.profiles).toHaveLength(2)
  })

  it('treats a missing schema version as version 1', () => {
    expect(snapshotOf(legacyV1Storage()).schemaVersion).toBe(1)
  })
})

describe('migrateLegacy on the v2 fixture', () => {
  const result = migrateLegacy(snapshotOf(legacyV2Storage()), NOW)

  it('produces only records that pass their schema', () => {
    expect(result.items.length).toBeGreaterThan(0)
    for (const item of result.items) {
      expect(() => RECORD_SCHEMAS[item.kind].parse(item.value)).not.toThrow()
    }
  })

  it('reports counts that match the items and skips nothing', () => {
    const counts: Partial<Record<RecordKind, number>> = {}
    for (const item of result.items) counts[item.kind] = (counts[item.kind] ?? 0) + 1
    expect(result.report.counts).toEqual(counts)
    expect(result.report.counts).toMatchObject({
      profile: 2,
      visit: 5,
      srtTarget: 2,
      progress: 1,
      draft: 1,
      learnedFact: 2,
      settings: 1,
    })
    expect(result.report.fromVersion).toBe(2)
    expect(result.report.skipped).toEqual([])
  })

  it('maps the five-face scale onto moods and keeps the old number', () => {
    const visits = ofKind(result.items, 'visit')
    const byId = (id: string) => visits.find((v) => v.id === id)
    expect(byId('visit-1')).toMatchObject({ mood: 'happy', legacyMood: 5 })
    expect(byId('visit-2')).toMatchObject({ mood: 'happy', legacyMood: 4 })
    expect(byId('visit-3')).toMatchObject({ mood: 'calm', legacyMood: 3 })
    expect(byId('visit-4')).toMatchObject({ mood: 'tired', legacyMood: 2 })
    expect(byId('visit-5')).toMatchObject({ mood: 'worried', legacyMood: 1 })
  })

  it('keeps visit ids, count and dates, and flags previews and unfinished visits', () => {
    const visits = ofKind(result.items, 'visit')
    expect(visits.map((v) => v.id).sort()).toEqual(waltVisits().map((v) => v.id as string).sort())
    for (const old of waltVisits()) {
      expect(visits.find((v) => v.id === old.id)?.startedAt).toBe(old.date)
    }
    expect(visits.find((v) => v.id === 'visit-4')?.preview).toBe(true)
    expect(visits.find((v) => v.id === 'visit-5')?.completed).toBe(false)
  })

  it('converts the transcript and summary', () => {
    const visit = ofKind(result.items, 'visit').find((v) => v.id === 'visit-1')
    expect(visit?.transcript).toEqual([
      expect.objectContaining({
        role: 'lane',
        quickReplies: ['Route 66', 'The coast road'],
      }),
      expect.objectContaining({ role: 'person', text: 'I loved Route 66 in the summer.' }),
    ])
    expect(visit?.summary).toMatchObject({
      overview: 'Walt told a happy story about Route 66.',
      notes: ['Seemed a little tired near the end'],
      engagement: 4,
      generatedBy: 'ai',
    })
  })

  it('keeps every typed word somewhere in the result (lossless)', () => {
    const typed: string[] = []
    const profile = waltProfile() as Record<string, unknown> & {
      family: { name: string; relationship: string; notes?: string }[]
      favoriteMusic: { title: string; youtubeUrl?: string; videoId?: string }[]
      favorites: Record<string, string[]>
      topicsToAvoid: string[]
      factsToReinforce: string[]
    }
    typed.push(
      profile.name as string,
      profile.preferredName as string,
      profile.hometown as string,
      profile.happyMemory as string,
      profile.lifeStory as string,
      profile.nickname as string
    )
    for (const f of profile.family) typed.push(f.name, f.relationship, ...(f.notes ? [f.notes] : []))
    for (const s of profile.favoriteMusic) {
      typed.push(s.title)
      if (s.youtubeUrl) typed.push(s.youtubeUrl)
      if (s.videoId) typed.push(s.videoId)
    }
    for (const list of Object.values(profile.favorites)) typed.push(...list)
    typed.push(...profile.topicsToAvoid, ...profile.factsToReinforce)

    for (const visit of waltVisits()) {
      for (const turn of (visit.transcript as Record<string, unknown>[] | undefined) ?? []) {
        typed.push(turn.text as string)
        typed.push(...((turn.suggestions as string[] | undefined) ?? []))
      }
      const summary = visit.summary as Record<string, unknown> | undefined
      if (summary) {
        typed.push(summary.summary as string, summary.encouragement as string)
        typed.push(...(summary.highlights as string[]), ...(summary.flags as string[]))
        typed.push(summary.mysteryNote as string)
      }
    }
    const learned = JSON.parse(legacyV2Storage()[`keepsake:learned:${WALT_ID}`]) as Record<
      string,
      string
    >[]
    for (const l of learned) typed.push(l.value, ...(l.quote ? [l.quote] : []))

    const out = JSON.stringify(result.items)
    const missing = typed.filter((t) => t && !out.includes(JSON.stringify(t).slice(1, -1)))
    expect(missing).toEqual([])
  })

  it('turns each fact to reinforce into a draft practice target', () => {
    const targets = ofKind(result.items, 'srtTarget')
    expect(targets.map((t) => t.answer)).toEqual(['June is my daughter', 'I live on Maple Street'])
    for (const t of targets) {
      expect(t).toMatchObject({
        status: 'draft',
        cue: '',
        source: 'migrated-fact',
        profileId: WALT_ID,
      })
    }
  })

  it('turns family into people with status unknown', () => {
    const walt = ofKind(result.items, 'profile').find((p) => p.id === WALT_ID)
    const people = walt?.people as Record<string, unknown>[]
    expect(people.map((p) => p.name)).toEqual(['Ruth', 'June', 'Buddy'])
    expect(people.every((p) => p.status === 'unknown')).toBe(true)
    expect(people[0]).toMatchObject({ relationship: 'wife', notes: 'Loved dancing on Fridays' })
  })

  it('turns songs into music prompts with a link and nothing embeddable', () => {
    const walt = ofKind(result.items, 'profile').find((p) => p.id === WALT_ID)
    const prompts = walt?.memoryPrompts as Record<string, unknown>[]
    expect(prompts).toHaveLength(2)
    expect(prompts.every((p) => p.kind === 'music')).toBe(true)
    expect(prompts[0].link).toBe('https://www.youtube.com/watch?v=abcdefghijk')
    expect(prompts[1].link).toBe('https://www.youtube.com/watch?v=zyxwvutsrqp')
    expect(JSON.stringify(prompts)).not.toMatch(/iframe|\/embed/i)
  })

  it('carries the API key, keeps the PIN hash out of the records', () => {
    const settings = ofKind(result.items, 'settings')[0]
    expect(settings.apiKey).toBe(FAKE_API_KEY)
    expect(settings.readAloudEnabled).toBe(false)
    expect(settings.voiceURI).toBe('Sample Voice')
    expect(settings.activeProfileId).toBe(WALT_ID)
    expect(result.legacyPinHash).toBe('abc123pinhash')
    expect(JSON.stringify(result.items)).not.toContain('abc123pinhash')
  })

  it('keeps the old model name only inside settings.legacy', () => {
    const settings = ofKind(result.items, 'settings')[0]
    expect(settings.legacy).toEqual({ model: 'claude-old-model' })
    expect(settings.laneModel).not.toBe('claude-old-model')
    expect(settings.summaryModel).not.toBe('claude-old-model')
  })
})

describe('mood edge cases', () => {
  it('drops an out-of-range mood but keeps the original in legacy.mood', () => {
    const result = migrateLegacy(snapshotOf(damagedStorage()), NOW)
    const visit = ofKind(result.items, 'visit').find((v) => v.id === 'bad-mood-visit')
    expect(visit).toBeDefined()
    expect(visit?.mood).toBeUndefined()
    expect(visit?.legacyMood).toBeUndefined()
    expect(visit?.legacy).toEqual({ mood: 9 })
  })
})

describe('settings fallbacks', () => {
  it('falls back to the first migrated profile when the active one was skipped', () => {
    const result = migrateLegacy(snapshotOf(damagedStorage()), NOW)
    expect(ofKind(result.items, 'settings')[0].activeProfileId).toBe('profile-good')
  })

  it('skips the settings record when there are no settings and no app state', () => {
    const entries = { ...legacyV2Storage() }
    delete entries['keepsake:settings']
    delete entries['keepsake:app']
    const result = migrateLegacy(snapshotOf(entries), NOW)
    expect(ofKind(result.items, 'settings')).toHaveLength(0)
    expect(result.legacyPinHash).toBeUndefined()
  })
})

describe('the demo profile', () => {
  it('is left behind, with its visits, and mentioned in the report', () => {
    const entries = legacyV2Storage()
    entries['keepsake:profiles'] = JSON.stringify([
      waltProfile(),
      { id: LEGACY_DEMO_PROFILE_ID, name: 'Demo Walter', preferredName: 'Walter' },
    ])
    entries[`keepsake:visits:${LEGACY_DEMO_PROFILE_ID}`] = JSON.stringify([
      { id: 'demo-visit-1', date: '2024-01-01T10:00:00.000Z', mood: 3 },
    ])
    const result = migrateLegacy(snapshotOf(entries), NOW)
    expect(ofKind(result.items, 'profile').map((p) => p.id)).toEqual([WALT_ID])
    expect(ofKind(result.items, 'visit').some((v) => v.id === 'demo-visit-1')).toBe(false)
    expect(result.report.skipped.some((line) => /demo/i.test(line))).toBe(true)
    // Demo visits are not reported as belonging to a deleted profile.
    expect(result.report.skipped.some((line) => line.includes('deleted profile'))).toBe(false)
  })
})

describe('the v1 fixture', () => {
  it('migrates without throwing and every record validates', () => {
    const result = migrateLegacy(snapshotOf(legacyV1Storage()), NOW)
    expect(result.report.fromVersion).toBe(1)
    expect(result.report.skipped).toEqual([])
    expect(result.report.counts).toMatchObject({ profile: 1, visit: 1, settings: 1 })
    for (const item of result.items) {
      expect(() => RECORD_SCHEMAS[item.kind].parse(item.value)).not.toThrow()
    }
    const profile = ofKind(result.items, 'profile')[0]
    expect(profile.favorites).toEqual({
      sports: [],
      drinks: [],
      foods: [],
      shows: [],
      hobbies: [],
    })
    expect(ofKind(result.items, 'settings')[0].activeProfileId).toBe('profile-v1-walt')
  })
})

describe('the damaged fixture', () => {
  const result = migrateLegacy(snapshotOf(damagedStorage()), NOW)

  it('never throws and migrates the good profile', () => {
    expect(ofKind(result.items, 'profile').map((p) => p.id)).toEqual(['profile-good'])
  })

  it('names each unreadable thing in plain English', () => {
    const skipped = result.report.skipped
    expect(skipped.filter((l) => l.includes('had no name or id'))).toHaveLength(1)
    expect(skipped.filter((l) => l.includes('had no id and could not be read'))).toHaveLength(1)
  })

  it('reports visits whose profile no longer exists', () => {
    expect(result.report.skipped.some((l) => l.includes('profile-gone'))).toBe(true)
    expect(ofKind(result.items, 'visit').some((v) => v.id === 'orphan-visit')).toBe(false)
  })

  it('handles an empty profile list without crashing', () => {
    const empty = migrateLegacy(
      { schemaVersion: 2, profiles: [], visits: {}, progress: {}, drafts: {}, learned: {} },
      NOW
    )
    expect(empty.items).toEqual([])
    expect(empty.report.skipped).toEqual([])
  })
})

describe('lossless edge cases', () => {
  const ID = 'profile-walt-edge'
  const oddProfile = {
    id: ID,
    name: 'Walt',
    preferredName: 'Walt',
    family: [
      { id: 'f1', name: 'Ruth', relationship: 'wife', pet: 'Biscuit the beagle' },
      'Aunt Mabel on the porch',
      { relationship: 'brother' },
    ],
    favoriteMusic: [
      { title: 'Truckin Blues', youtubeUrl: 'https://youtu.be/abc', mood: 'cheerful' },
      'Convoy',
      { id: 'm2' },
    ],
    favorites: { foods: ['pie', 42], drinks: 'black coffee', sports: [] },
    topicsToAvoid: ['the accident', { topic: 'the old depot' }],
    factsToReinforce: 'I drove a blue Kenworth',
  }
  const oddVisit = {
    id: 'visit-edge',
    date: '2024-05-05T10:00:00.000Z',
    transcript: [
      { role: 'lane', text: 'Hello Walt', suggestions: ['Hi', 7], mood: 'warm' },
      { role: 'patient', text: 'Hello there' },
      { role: 'narrator', text: 'A quiet pause' },
    ],
  }
  const snapshot: LegacySnapshot = {
    schemaVersion: 2,
    profiles: [oddProfile],
    visits: { [ID]: [oddVisit] },
    progress: {},
    drafts: { [ID]: { visit: 'not a visit', stepIndex: 1 } },
    learned: { [ID]: ['Walt likes pie', { value: 'Walt drove a Kenworth', kind: 'fact' }] },
  }
  const result = migrateLegacy(snapshot, NOW)
  const out = JSON.stringify(result.items)
  const unreadable = JSON.stringify(
    (ofKind(result.items, 'settings')[0].legacy as { unreadable: unknown[] }).unreadable
  )
  const skipped = result.report.skipped.join('\n')

  it('keeps every produced record valid', () => {
    for (const item of result.items) {
      expect(() => RECORD_SCHEMAS[item.kind].parse(item.value)).not.toThrow()
    }
  })

  it('keeps unreadable and extra family details', () => {
    expect(out).toContain('Aunt Mabel on the porch')
    expect(out).toContain('"brother"')
    expect(out).toContain('Biscuit the beagle')
    expect(skipped).toContain('family entries for Walt')
    expect(skipped).toContain('details on a family member for Walt')
  })

  it('keeps unreadable and extra song details', () => {
    expect(out).toContain('Convoy')
    expect(out).toContain('"m2"')
    expect(out).toContain('cheerful')
    expect(skipped).toContain('songs for Walt')
    expect(skipped).toContain('details on a song for Walt')
  })

  it('keeps list items that are not text', () => {
    expect(out).toContain('nonText_favorites_foods')
    expect(out).toContain('42')
    expect(out).toContain('black coffee')
    expect(out).toContain('the old depot')
    expect(out).toContain('I drove a blue Kenworth')
    expect(skipped).toContain('list items for Walt were not plain text')
  })

  it('records odd speaker labels, but not the old "patient" label', () => {
    const visit = ofKind(result.items, 'visit')[0]
    expect(visit.legacy).toMatchObject({
      turnRoles: [{ index: 2, role: 'narrator' }],
      turnExtraFields: [{ index: 0, mood: 'warm', nonTextSuggestions: [7] }],
    })
    expect(JSON.stringify(visit.legacy)).not.toContain('patient')
    expect(skipped).toContain('speaker labels in the visit on 2024-05-05')
    expect(skipped).toContain('details on messages in the visit on 2024-05-05')
  })

  it('keeps a draft whose visit cannot be read', () => {
    expect(unreadable).toContain('not a visit')
    expect(result.report.skipped).toContain('An unfinished visit could not be read.')
  })

  it('keeps a learned fact that is not an object', () => {
    expect(unreadable).toContain('Walt likes pie')
    expect(result.report.skipped).toContain('Something Lane noticed could not be read.')
    // The object-shaped entry is not a full fact either, so it is kept too.
    expect(unreadable).toContain('Walt drove a Kenworth')
  })

  it('is deterministic', () => {
    expect(migrateLegacy(snapshot, NOW)).toEqual(result)
  })

  it('still skips nothing for the clean v2 fixture', () => {
    const clean = migrateLegacy(snapshotOf(legacyV2Storage()), NOW)
    expect(clean.report.skipped).toEqual([])
    for (const item of clean.items) {
      expect(() => RECORD_SCHEMAS[item.kind].parse(item.value)).not.toThrow()
    }
  })
})

describe('backup files', () => {
  it('accepts an old backup object', () => {
    const snap = legacySnapshotFromBackup(legacyBackupFile())
    expect(snap).not.toBeNull()
    expect(snap?.profiles).toHaveLength(1)
    expect(snap?.visits[WALT_ID]).toHaveLength(5)
    expect(snap?.schemaVersion).toBe(2)
    expect(migrateLegacy(snap as LegacySnapshot, NOW).report.skipped).toEqual([])
  })

  it('rejects things that are not a Keepsake backup', () => {
    expect(legacySnapshotFromBackup(null)).toBeNull()
    expect(legacySnapshotFromBackup([])).toBeNull()
    expect(legacySnapshotFromBackup({ ...legacyBackupFile(), app: 'other' })).toBeNull()
    const noProfiles = legacyBackupFile()
    delete noProfiles.profiles
    expect(legacySnapshotFromBackup(noProfiles)).toBeNull()
  })

  it('writes a backup with profiles and visits but no secrets', () => {
    const backup = legacySnapshotToBackup(snapshotOf(legacyV2Storage()), NOW)
    expect(backup.app).toBe('keepsake')
    expect(backup.exportedAt).toBe(NOW)
    expect(backup.profiles).toHaveLength(2)
    expect(Object.keys(backup.visits as object)).toContain(WALT_ID)
    const text = JSON.stringify(backup)
    expect(text).not.toContain('apiKey')
    expect(text).not.toContain('pinHash')
    expect(text).not.toContain(FAKE_API_KEY)
    expect(text).not.toContain('abc123pinhash')
  })
})

describe('verifyLegacyPin', () => {
  const salted = (pin: string) => 'keepsake-pin-v1:' + pin

  it('checks the SHA-256 form', async () => {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(salted(FAKE_PIN))
    )
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    expect(await verifyLegacyPin(FAKE_PIN, hex)).toBe(true)
    expect(await verifyLegacyPin('4321', hex)).toBe(false)
  })

  it('checks the fnv- fallback form', async () => {
    const fnv = (value: string) => {
      let hash = 0x811c9dc5
      for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return 'fnv-' + hash.toString(16).padStart(8, '0')
    }
    const stored = fnv(salted(FAKE_PIN))
    expect(await verifyLegacyPin(FAKE_PIN, stored)).toBe(true)
    expect(await verifyLegacyPin('4321', stored)).toBe(false)
  })

  it('rejects an empty stored hash', async () => {
    expect(await verifyLegacyPin(FAKE_PIN, '')).toBe(false)
  })
})

describe('purity', () => {
  it('gives deep-equal output when migrating the same snapshot twice', () => {
    const snap = snapshotOf(legacyV2Storage())
    expect(migrateLegacy(snap, NOW)).toEqual(migrateLegacy(snap, NOW))
  })

  it('does not change the snapshot it is given', () => {
    const snap = snapshotOf(legacyV2Storage())
    const before = JSON.stringify(snap)
    migrateLegacy(snap, NOW)
    expect(JSON.stringify(snap)).toBe(before)
  })
})
