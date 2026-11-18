// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  FAKE_API_KEY,
  FAKE_PIN,
  WALT_ID,
  damagedStorage,
  legacyV1Storage,
  legacyV2Storage,
  waltVisits,
} from '../../test/fixtures/legacy'
import { KeepsakeStore } from '../store'
import type { StorageAdapter, StoredRecord, WriteBatch } from '../storage/adapter'
import { MemoryStorageAdapter } from '../storage/memoryAdapter'
import {
  META_LEGACY_MIGRATION,
  META_LEGACY_PIN,
  claimLegacyPin,
  finishLegacyMigration,
  legacyPinPending,
  runLegacyMigration,
  type LegacyMigrationRecord,
} from './legacyRunner'
import { LEGACY_PHOTO_DB, type LegacyEnv } from './legacySource'

const NOW = '2026-11-16T12:00:00.000Z'

function mutableStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries))
  return {
    get length() {
      return map.size
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    remaining: () => [...map.keys()].sort(),
    snapshot: () => Object.fromEntries(map),
  }
}

async function sha(pin: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('keepsake-pin-v1:' + pin)
  )
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function v2WithPin(pin: string | null): Promise<Record<string, string>> {
  const entries = legacyV2Storage()
  const settings = JSON.parse(entries['keepsake:settings']) as Record<string, unknown>
  if (pin === null) delete settings.pinHash
  else settings.pinHash = await sha(pin)
  entries['keepsake:settings'] = JSON.stringify(settings)
  return entries
}

function waitFor(req: IDBRequest | IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    if ('oncomplete' in req) req.oncomplete = () => resolve()
    else req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

async function seedPhotos(idb: IDBFactory, rows: Record<string, unknown>[]): Promise<void> {
  const open = idb.open(LEGACY_PHOTO_DB, 1)
  open.onupgradeneeded = () => {
    const store = open.result.createObjectStore('photos', { keyPath: 'id' })
    store.createIndex('byProfile', 'profileId')
  }
  await waitFor(open)
  const db = open.result
  const tx = db.transaction('photos', 'readwrite')
  for (const row of rows) tx.objectStore('photos').put(row)
  await waitFor(tx)
  db.close()
}

async function dbNames(idb: IDBFactory): Promise<string[]> {
  return (await idb.databases()).map((d) => d.name ?? '')
}

interface Setup {
  adapter: MemoryStorageAdapter
  store: KeepsakeStore
  localStorage: ReturnType<typeof mutableStorage>
  sessionStorage: ReturnType<typeof mutableStorage>
  idb: IDBFactory
  env: LegacyEnv
}

async function setup(entries: Record<string, string>): Promise<Setup> {
  const adapter = new MemoryStorageAdapter()
  const store = await KeepsakeStore.open(adapter)
  const localStorage = mutableStorage(entries)
  const sessionStorage = mutableStorage({ 'keepsake:unlocked': '1' })
  const idb = new IDBFactory()
  return {
    adapter,
    store,
    localStorage,
    sessionStorage,
    idb,
    env: { localStorage, sessionStorage, indexedDB: idb },
  }
}

const PHOTO_A = new Uint8Array([1, 2, 3, 4, 5])
const PHOTO_B = new Uint8Array([200, 100, 50])

function waltPhotoRows(): Record<string, unknown>[] {
  return [
    {
      id: 'photo-a',
      profileId: WALT_ID,
      caption: 'Walt and the red truck',
      createdAt: '2024-02-01T10:00:00.000Z',
      blob: PHOTO_A,
    },
    {
      id: 'photo-b',
      profileId: WALT_ID,
      caption: 'The coast road',
      createdAt: '2024-02-02T10:00:00.000Z',
      blob: PHOTO_B,
    },
    { id: 'photo-c', profileId: 'profile-unknown', caption: 'Nobody', blob: new Uint8Array([7]) },
  ]
}

/** A photo database whose only photo belongs to nobody: skipped, but the database exists. */
function orphanPhotoRows(): Record<string, unknown>[] {
  return [
    { id: 'photo-c', profileId: 'profile-unknown', caption: 'Nobody', blob: new Uint8Array([7]) },
  ]
}

describe('runLegacyMigration', () => {
  it('reports nothing to migrate for empty storage and writes nothing', async () => {
    const s = await setup({})
    expect(await runLegacyMigration(s.store, s.env, NOW)).toEqual({ status: 'nothing-to-migrate' })
    expect(await s.adapter.listAll()).toEqual([])
    expect(await s.adapter.getMeta(META_LEGACY_MIGRATION)).toBeUndefined()
    expect(await s.adapter.getMeta(META_LEGACY_PIN)).toBeUndefined()
  })

  it('reports nothing to migrate when only unrelated keys exist', async () => {
    const s = await setup({ 'other-app': '1' })
    expect(await runLegacyMigration(s.store, s.env, NOW)).toEqual({ status: 'nothing-to-migrate' })
  })

  it('reports nothing to migrate when the environment has no localStorage', async () => {
    const s = await setup({})
    expect(await runLegacyMigration(s.store, {}, NOW)).toEqual({ status: 'nothing-to-migrate' })
  })

  it('moves the v2 data into the store', async () => {
    const s = await setup(await v2WithPin(null))
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return

    const profiles = await s.store.list('profile')
    expect(profiles.map((p) => p.id)).toContain(WALT_ID)
    expect((await s.store.get('profile', WALT_ID))?.preferredName).toBe('Walt')

    const visits = await s.store.list('visit', WALT_ID)
    expect(visits.map((v) => v.id).sort()).toEqual(
      waltVisits()
        .map((v) => v.id as string)
        .sort()
    )
    expect(await s.store.list('progress')).toHaveLength(1)
    expect(await s.store.list('draft')).toHaveLength(1)
    expect(await s.store.list('learnedFact')).toHaveLength(2)
    expect((await s.store.list('srtTarget')).length).toBeGreaterThan(0)
    expect((await s.store.getSettings()).apiKey).toBe(FAKE_API_KEY)

    const record = result.record
    expect(record.at).toBe(NOW)
    expect(record.sourceCleared).toBe(false)
    expect(record.photoCount).toBe(0)
    for (const [kind, count] of Object.entries(record.counts)) {
      const listed = await s.store.list(kind as 'profile')
      expect(listed).toHaveLength(count)
    }
    // The stored copy keeps counts only: the skipped lines can name the person.
    expect(await s.adapter.getMeta(META_LEGACY_MIGRATION)).toEqual({ ...record, skipped: [] })
    expect(record.skippedCount).toBe(record.skipped.length)
  })

  it('does not touch the old data at all', async () => {
    const entries = await v2WithPin(FAKE_PIN)
    const s = await setup(entries)
    await seedPhotos(s.idb, orphanPhotoRows())
    const before = s.localStorage.snapshot()
    const sessionBefore = s.sessionStorage.snapshot()
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    expect(s.localStorage.snapshot()).toEqual(before)
    expect(s.localStorage.snapshot()).toEqual(entries)
    expect(s.sessionStorage.snapshot()).toEqual(sessionBefore)
    expect(await dbNames(s.idb)).toContain(LEGACY_PHOTO_DB)
  })

  it('brings photos across with identical bytes and skips orphans', async () => {
    const s = await setup(await v2WithPin(null))
    await seedPhotos(s.idb, waltPhotoRows())
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result).toMatchObject({ status: 'migrated' })
    if (result.status !== 'migrated') return

    const photos = await s.store.list('photo')
    expect(photos.map((p) => p.id).sort()).toEqual(['photo-a', 'photo-b'])
    expect(photos.find((p) => p.id === 'photo-a')?.caption).toBe('Walt and the red truck')
    expect(photos.find((p) => p.id === 'photo-b')?.caption).toBe('The coast road')
    expect([...(await s.store.getPhotoBytes('photo-a'))!]).toEqual([...PHOTO_A])
    expect([...(await s.store.getPhotoBytes('photo-b'))!]).toEqual([...PHOTO_B])
    expect(await s.store.getPhotoBytes('photo-c')).toBeUndefined()
    expect(result.record.photoCount).toBe(2)
    expect(result.record.counts.photo).toBe(2)
    expect(result.record.skipped.join(' ')).toMatch(/photo/i)
  })

  it('succeeds without a photo database and does not leave an empty one behind', async () => {
    const s = await setup(await v2WithPin(null))
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    expect(await dbNames(s.idb)).not.toContain(LEGACY_PHOTO_DB)
  })

  it('does nothing the second time', async () => {
    const s = await setup(await v2WithPin(null))
    const first = await runLegacyMigration(s.store, s.env, NOW)
    expect(first.status).toBe('migrated')
    const keysBefore = (await s.adapter.listAll()).map((r) => r.key).sort()
    const second = await runLegacyMigration(s.store, s.env, '2027-01-01T00:00:00.000Z')
    expect(second.status).toBe('already-done')
    if (first.status === 'migrated' && second.status === 'already-done') {
      expect(second.record).toEqual({ ...first.record, skipped: [] })
    }
    expect((await s.adapter.listAll()).map((r) => r.key).sort()).toEqual(keysBefore)
  })

  it('refuses when the store already has a record, and changes nothing', async () => {
    const entries = await v2WithPin(FAKE_PIN)
    const s = await setup(entries)
    await s.store.save('profile', {
      id: 'profile-existing',
      name: 'Existing',
      preferredName: 'Existing',
      createdAt: NOW,
      updatedAt: NOW,
    })
    const before = (await s.adapter.listAll()).map((r) => r.key)
    expect(await runLegacyMigration(s.store, s.env, NOW)).toEqual({ status: 'store-not-empty' })
    expect((await s.adapter.listAll()).map((r) => r.key)).toEqual(before)
    expect(await s.adapter.getMeta(META_LEGACY_MIGRATION)).toBeUndefined()
    expect(await s.adapter.getMeta(META_LEGACY_PIN)).toBeUndefined()
    expect(s.localStorage.snapshot()).toEqual(entries)
  })

  it('reports locked when the store is locked, and changes nothing', async () => {
    const entries = await v2WithPin(null)
    const s = await setup(entries)
    await s.store.createVault('secret-phrase', 1000)
    s.store.lock()
    expect(await runLegacyMigration(s.store, s.env, NOW)).toEqual({ status: 'locked' })
    expect(await s.adapter.listAll()).toEqual([])
    expect(s.localStorage.snapshot()).toEqual(entries)
  })

  it('offers an old-format backup without the API key or the PIN hash', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return
    const backup = result.legacyBackup
    expect(backup.app).toBe('keepsake')
    expect(backup.exportedAt).toBe(NOW)
    expect(JSON.stringify(backup.profiles)).toContain('Walter Example')
    const visits = backup.visits as Record<string, unknown[]>
    expect(visits[WALT_ID]).toHaveLength(5)
    const json = JSON.stringify(backup)
    expect(json).not.toContain(FAKE_API_KEY)
    expect(json).not.toContain(await sha(FAKE_PIN))
    expect(json).not.toContain('pinHash')
    expect(json).not.toContain('apiKey')
  })

  it('migrates the v1 shape and verifies it', async () => {
    const s = await setup(legacyV1Storage())
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return
    expect(result.record.fromVersion).toBe(1)
    expect(result.needsPin).toBe(false)
    expect((await s.store.get('profile', 'profile-v1-walt'))?.preferredName).toBe('Walt')
    expect(await s.store.list('visit', 'profile-v1-walt')).toHaveLength(1)
  })

  it('never throws on damaged data, keeps the good part, and keeps content out of meta', async () => {
    const entries = damagedStorage()
    entries['keepsake:settings'] = JSON.stringify({ apiKey: FAKE_API_KEY })
    entries['keepsake:profiles'] = JSON.stringify([
      {
        name: 'No Id Person',
        lifeStory: 'A secret life story that must never be copied into meta.',
      },
      { id: 'profile-good', name: 'Good Walt', preferredName: 'Good Walt' },
    ])
    const s = await setup(entries)
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return
    expect((await s.store.get('profile', 'profile-good'))?.preferredName).toBe('Good Walt')
    expect(result.record.skipped.length).toBeGreaterThan(0)
    const metaJson = JSON.stringify(await s.adapter.getMeta(META_LEGACY_MIGRATION))
    expect(metaJson).not.toContain('secret life story')
    expect(metaJson).not.toContain(FAKE_API_KEY)
    expect(metaJson).toContain('"skipped"')
  })

  it('keeps life story and API key out of meta for the rich fixture too', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    await runLegacyMigration(s.store, s.env, NOW)
    const metaJson = JSON.stringify(await s.adapter.getMeta(META_LEGACY_MIGRATION))
    expect(metaJson).not.toContain('forty years')
    expect(metaJson).not.toContain(FAKE_API_KEY)
    expect(JSON.stringify(await s.adapter.getMeta(META_LEGACY_MIGRATION))).not.toContain('Ruth')
  })
})

describe('old PIN hand-over', () => {
  it('holds the old hash until the PIN is typed, then encrypts everything', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return
    expect(result.needsPin).toBe(true)
    expect(await legacyPinPending(s.store)).toBe(true)
    expect(await s.adapter.getMeta(META_LEGACY_PIN)).toBe(await sha(FAKE_PIN))

    expect(await claimLegacyPin(s.store, 'wrong', 'wrong', 1000)).toBe('wrong-pin')
    expect(s.store.status()).toBe('none')
    expect(await legacyPinPending(s.store)).toBe(true)

    expect(await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)).toBe('ok')
    expect(s.store.status()).toBe('unlocked')
    expect(await legacyPinPending(s.store)).toBe(false)
    expect(await s.adapter.getMeta(META_LEGACY_PIN)).toBeUndefined()

    const all = await s.adapter.listAll()
    expect(all.length).toBeGreaterThan(0)
    for (const record of all) {
      expect(record.plain).toBeUndefined()
      expect(record.sealed).toBeDefined()
    }
    expect(JSON.stringify(all)).not.toContain(FAKE_API_KEY)

    const reopened = await KeepsakeStore.open(s.adapter)
    expect(reopened.status()).toBe('locked')
    expect(await reopened.unlock('nope')).toBe(false)
    expect(await reopened.unlock(FAKE_PIN)).toBe(true)
    expect((await reopened.get('profile', WALT_ID))?.preferredName).toBe('Walt')
    expect((await reopened.getSettings()).apiKey).toBe(FAKE_API_KEY)

    expect(await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)).toBe('not-needed')
  })

  it('seals photo bytes when the PIN is claimed', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    await seedPhotos(s.idb, waltPhotoRows())
    await runLegacyMigration(s.store, s.env, NOW)
    await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)
    const photo = await s.adapter.get('photo', 'photo-a')
    expect(photo?.bytes).toBeUndefined()
    expect(photo?.sealedBytes).toBeDefined()
    expect([...(await s.store.getPhotoBytes('photo-a'))!]).toEqual([...PHOTO_A])
  })

  it('lets a new passphrase replace the old PIN', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    await runLegacyMigration(s.store, s.env, NOW)
    expect(await claimLegacyPin(s.store, FAKE_PIN, 'a much longer family passphrase', 1000)).toBe(
      'ok'
    )
    const reopened = await KeepsakeStore.open(s.adapter)
    expect(await reopened.unlock(FAKE_PIN)).toBe(false)
    expect(await reopened.unlock('a much longer family passphrase')).toBe(true)
    expect((await reopened.get('profile', WALT_ID))?.preferredName).toBe('Walt')
  })

  it('needs no PIN when the old data had none', async () => {
    const s = await setup(await v2WithPin(null))
    const result = await runLegacyMigration(s.store, s.env, NOW)
    expect(result.status).toBe('migrated')
    if (result.status !== 'migrated') return
    expect(result.needsPin).toBe(false)
    expect(await legacyPinPending(s.store)).toBe(false)
    expect(await s.adapter.getMeta(META_LEGACY_PIN)).toBeUndefined()
    expect(await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)).toBe('not-needed')
    expect(s.store.status()).toBe('none')
  })

  it('answers not-needed before any migration has run', async () => {
    const s = await setup({})
    expect(await legacyPinPending(s.store)).toBe(false)
    expect(await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)).toBe('not-needed')
  })
})

/** Passes everything through, with hooks to misbehave. */
class TestAdapter implements StorageAdapter {
  readonly persistent = true
  rejectWrites = false
  alterKey: string | null = null
  constructor(readonly inner: MemoryStorageAdapter) {}
  getMeta<T>(key: string): Promise<T | undefined> {
    return this.inner.getMeta<T>(key)
  }
  async get(kind: string, id: string): Promise<StoredRecord | undefined> {
    const record = await this.inner.get(kind, id)
    if (record && record.key === this.alterKey) {
      const plain = record.plain as Record<string, unknown>
      return { ...record, plain: { ...plain, theme: 'Something else entirely' } }
    }
    return record
  }
  list(kind: string, profileId?: string): Promise<StoredRecord[]> {
    return this.inner.list(kind, profileId)
  }
  listAll(): Promise<StoredRecord[]> {
    return this.inner.listAll()
  }
  async write(batch: WriteBatch): Promise<void> {
    if (this.rejectWrites) throw new Error('the disk is full')
    return this.inner.write(batch)
  }
  clear(): Promise<void> {
    return this.inner.clear()
  }
}

describe('failure handling', () => {
  it('rolls back when the copy read back does not match', async () => {
    const entries = await v2WithPin(FAKE_PIN)
    const inner = new MemoryStorageAdapter()
    const adapter = new TestAdapter(inner)
    adapter.alterKey = 'visit:visit-1'
    const store = await KeepsakeStore.open(adapter)
    const localStorage = mutableStorage(entries)
    const result = await runLegacyMigration(
      store,
      { localStorage, indexedDB: new IDBFactory() },
      NOW
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.reason).toMatch(/visit/)
    expect(await inner.listAll()).toEqual([])
    expect(await inner.getMeta(META_LEGACY_MIGRATION)).toBeUndefined()
    expect(await inner.getMeta(META_LEGACY_PIN)).toBeUndefined()
    expect(localStorage.snapshot()).toEqual(entries)
  })

  it('rolls back when a photo does not read back the same', async () => {
    const entries = await v2WithPin(null)
    const inner = new MemoryStorageAdapter()
    const adapter = new TestAdapter(inner)
    const store = await KeepsakeStore.open(adapter)
    const idb = new IDBFactory()
    await seedPhotos(idb, waltPhotoRows())
    // Make the stored photo bytes differ from what was read: the only reason for the rollback.
    const realGet = adapter.get.bind(adapter)
    adapter.get = async (kind, id) => {
      const record = await realGet(kind, id)
      if (kind === 'photo' && record?.bytes) return { ...record, bytes: new Uint8Array([0]) }
      return record
    }
    const localStorage = mutableStorage(entries)
    const result = await runLegacyMigration(store, { localStorage, indexedDB: idb }, NOW)
    expect(result.status).toBe('failed')
    expect(await inner.listAll()).toEqual([])
    expect(await inner.getMeta(META_LEGACY_MIGRATION)).toBeUndefined()
  })

  it('reports failure and stores nothing when the write is rejected', async () => {
    const entries = await v2WithPin(FAKE_PIN)
    const inner = new MemoryStorageAdapter()
    const adapter = new TestAdapter(inner)
    adapter.rejectWrites = true
    const store = await KeepsakeStore.open(adapter)
    const localStorage = mutableStorage(entries)
    const result = await runLegacyMigration(
      store,
      { localStorage, indexedDB: new IDBFactory() },
      NOW
    )
    expect(result).toEqual({ status: 'failed', reason: 'the disk is full' })
    expect(await inner.listAll()).toEqual([])
    expect(await inner.getMeta(META_LEGACY_MIGRATION)).toBeUndefined()
    expect(localStorage.snapshot()).toEqual(entries)
  })
})

describe('finishLegacyMigration', () => {
  it('returns false before any migration and clears nothing', async () => {
    const entries = await v2WithPin(null)
    const s = await setup(entries)
    expect(await finishLegacyMigration(s.store, s.env)).toBe(false)
    expect(s.localStorage.snapshot()).toEqual(entries)
  })

  it('removes the old copy after a successful migration and keeps the new data', async () => {
    const s = await setup({ ...(await v2WithPin(null)), 'other-app': 'keep me' })
    await seedPhotos(s.idb, orphanPhotoRows())
    await runLegacyMigration(s.store, s.env, NOW)

    expect(await finishLegacyMigration(s.store, s.env)).toBe(true)
    expect(s.localStorage.remaining()).toEqual(['other-app'])
    expect(s.sessionStorage.remaining()).toEqual([])
    expect(await dbNames(s.idb)).not.toContain(LEGACY_PHOTO_DB)
    const record = await s.adapter.getMeta<LegacyMigrationRecord>(META_LEGACY_MIGRATION)
    expect(record?.sourceCleared).toBe(true)

    expect((await s.store.get('profile', WALT_ID))?.preferredName).toBe('Walt')
    expect(await s.store.list('visit', WALT_ID)).toHaveLength(5)

    expect(await finishLegacyMigration(s.store, s.env)).toBe(true)
    // With the old data gone, a later start must not migrate again.
    expect((await runLegacyMigration(s.store, s.env, NOW)).status).toBe('already-done')
  })

  it('works after the PIN has been claimed', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    await runLegacyMigration(s.store, s.env, NOW)
    await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)
    expect(await finishLegacyMigration(s.store, s.env)).toBe(true)
    expect(s.localStorage.remaining()).toEqual([])
  })

  it('refuses while the store is locked and clears nothing', async () => {
    const s = await setup(await v2WithPin(FAKE_PIN))
    await runLegacyMigration(s.store, s.env, NOW)
    await claimLegacyPin(s.store, FAKE_PIN, FAKE_PIN, 1000)
    s.store.lock()
    const before = s.localStorage.snapshot()
    expect(await finishLegacyMigration(s.store, s.env)).toBe(false)
    expect(s.localStorage.snapshot()).toEqual(before)
    expect(
      (await s.adapter.getMeta<LegacyMigrationRecord>(META_LEGACY_MIGRATION))?.sourceCleared
    ).toBe(false)
  })

  it('still finishes after the caretaker deleted a migrated person on purpose', async () => {
    const s = await setup(await v2WithPin(null))
    await runLegacyMigration(s.store, s.env, NOW)
    await s.store.removeProfile(WALT_ID)
    expect(await finishLegacyMigration(s.store, s.env)).toBe(true)
    expect(Object.keys(s.localStorage.snapshot()).some((k) => k.startsWith('keepsake:'))).toBe(false)
  })

  it('refuses while any migrated record cannot be read back', async () => {
    const s = await setup(await v2WithPin(null))
    await runLegacyMigration(s.store, s.env, NOW)
    // Damage one stored visit so it no longer passes its schema.
    const [visit] = await s.adapter.list('visit')
    await s.adapter.write({ put: [{ ...visit, plain: { broken: true } }] })
    const before = s.localStorage.snapshot()
    expect(await finishLegacyMigration(s.store, s.env)).toBe(false)
    expect(s.localStorage.snapshot()).toEqual(before)
  })
})

describe('a store that forgets everything when the tab closes', () => {
  it('neither migrates nor clears the old copy', async () => {
    const adapter = new MemoryStorageAdapter({ persistent: false })
    const store = await KeepsakeStore.open(adapter)
    const s = await setup(await v2WithPin(null))
    const before = s.localStorage.snapshot()
    expect(await runLegacyMigration(store, s.env, NOW)).toEqual({ status: 'not-persistent' })
    expect(await adapter.listAll()).toEqual([])
    expect(await finishLegacyMigration(store, s.env)).toBe(false)
    expect(s.localStorage.snapshot()).toEqual(before)
  })
})
