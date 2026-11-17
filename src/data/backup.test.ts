// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { legacyBackupFile } from '../test/fixtures/legacy'
import {
  BackupError,
  DELETE_CONFIRMATION,
  NotConfirmedError,
  backupFileName,
  deleteEverything,
  exportEncrypted,
  exportPlain,
  inspectBackup,
  isDeleteConfirmation,
  readBackup,
  restoreBackup,
} from './backup'
import { RECORD_KINDS, SCHEMA_VERSION, type RecordInput, type RecordKind } from './schemas'
import { MemoryStorageAdapter } from './storage/memoryAdapter'
import { KeepsakeStore, LockedError } from './store'

const FAST = 1000
const NOW = '2025-01-01T00:00:00.000Z'
const API_KEY = 'sk-ant-test-not-real'
const PASSPHRASE = 'correct horse battery'
const STORY = 'Hauled frozen peaches from Georgia to Chicago every October'
const LINE = 'The best coffee was at the Dixie diner outside Memphis'
const NAME = 'Walter Example'
const BYTES = new Uint8Array([1, 2, 3, 250])

function profile(id: string, preferredName: string, story = STORY): RecordInput<'profile'> {
  return {
    id,
    name: id === 'walt' ? NAME : `${preferredName} Sample`,
    preferredName,
    birthYear: 1941,
    lifeStory: [
      { id: `${id}-s1`, section: 'work', text: story, source: 'caretaker', createdAt: NOW, updatedAt: NOW },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function visit(id: string, profileId: string, withTranscript = false): RecordInput<'visit'> {
  return {
    id,
    profileId,
    startedAt: NOW,
    transcript: withTranscript ? [{ role: 'person', text: LINE, ts: NOW }] : [],
  }
}

/** Walt, 84, retired truck driver, with one of every kind of record. */
async function fillStore(store: KeepsakeStore): Promise<void> {
  await store.save('profile', profile('walt', 'Walt'))
  await store.save('visit', visit('v1', 'walt', true))
  await store.save('visit', visit('v2', 'walt'))
  await store.save('note', {
    id: 'n1',
    profileId: 'walt',
    text: 'Liked the harmonica today',
    createdAt: NOW,
    updatedAt: NOW,
  })
  await store.save('srtTarget', {
    id: 't1',
    profileId: 'walt',
    cue: 'Who is your helper today?',
    answer: 'Jamie',
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
  })
  await store.save('distressEvent', {
    id: 'd1',
    profileId: 'walt',
    ts: NOW,
    level: 'mild',
    source: 'lane',
    laneAction: 'Changed the subject gently',
  })
  await store.save('learnedFact', {
    id: 'f1',
    profileId: 'walt',
    category: 'food',
    value: 'Likes peach pie',
    sourceVisitId: 'v1',
    visitDate: NOW,
    status: 'pending',
  })
  await store.savePhoto(
    { id: 'p1', profileId: 'walt', caption: 'Truck stop', createdAt: NOW },
    new Uint8Array(BYTES)
  )
  await store.saveSettings({ apiKey: API_KEY, caretakerName: 'Jamie', activeProfileId: 'walt' })
}

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get length() {
      return map.size
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

async function dump(adapter: MemoryStorageAdapter): Promise<string> {
  return JSON.stringify(await adapter.listAll())
}

async function newStore(): Promise<{ adapter: MemoryStorageAdapter; store: KeepsakeStore }> {
  const adapter = new MemoryStorageAdapter()
  return { adapter, store: await KeepsakeStore.open(adapter) }
}

async function catchError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  return undefined
}

async function expectBackupError(run: () => Promise<unknown>, code: string): Promise<void> {
  const error = await catchError(run)
  expect(error).toBeInstanceOf(BackupError)
  const backupError = error as BackupError
  expect(backupError.code).toBe(code)
  expect(backupError.message.length).toBeGreaterThan(0)
  // "damaged" is also plain English, so only the hyphenated codes can be told apart.
  if (code.includes('-')) expect(backupError.message).not.toContain(code)
  expect(backupError.message).not.toMatch(/Error|\bat \w+|undefined/)
}

let adapter: MemoryStorageAdapter
let store: KeepsakeStore

beforeEach(async () => {
  ;({ adapter, store } = await newStore())
  await fillStore(store)
})

describe('exportPlain', () => {
  it('is valid JSON with the keepsake markers and the life story', async () => {
    const text = await exportPlain(store)
    const file = JSON.parse(text) as Record<string, unknown>
    expect(file.app).toBe('keepsake')
    expect(file.format).toBe('plain-export')
    expect(file.schemaVersion).toBe(SCHEMA_VERSION)
    expect(text).toContain(STORY)
  })

  it('never contains the API key, even when asked to', async () => {
    expect(await exportPlain(store)).not.toContain(API_KEY)
    expect(await exportPlain(store, { includeApiKey: true })).not.toContain(API_KEY)
  })

  it('includes photo data by default and none with includePhotos false', async () => {
    const withPhotos = JSON.parse(await exportPlain(store)) as { photos: unknown[] }
    const without = JSON.parse(await exportPlain(store, { includePhotos: false })) as {
      photos: unknown[]
    }
    expect(withPhotos.photos).toHaveLength(1)
    expect(without.photos).toEqual([])
  })

  it('exports an empty store as a valid file with no records', async () => {
    const empty = await newStore()
    const contents = await readBackup(await exportPlain(empty.store))
    expect(contents.items).toEqual([])
    expect(contents.photos).toEqual([])
  })
})

describe('exportEncrypted', () => {
  it('hides names, stories, transcripts, the key, and the passphrase', async () => {
    const text = await exportEncrypted(store, PASSPHRASE, { iterations: FAST, includeApiKey: true })
    for (const secret of [NAME, 'Walt', STORY, LINE, API_KEY, PASSPHRASE]) {
      expect(text).not.toContain(secret)
    }
    const file = JSON.parse(text) as { kdf: { iterations: number; salt: string } }
    expect(file.kdf.iterations).toBe(FAST)
    expect(file.kdf.salt.length).toBeGreaterThan(0)
  })

  it('makes a different file each time (fresh salt and iv)', async () => {
    const a = await exportEncrypted(store, PASSPHRASE, { iterations: FAST })
    const b = await exportEncrypted(store, PASSPHRASE, { iterations: FAST })
    expect(a).not.toBe(b)
  })

  it('refuses an empty passphrase', async () => {
    await expect(exportEncrypted(store, '', { iterations: FAST })).rejects.toThrow()
  })
})

describe('encrypted round trip', () => {
  it('restores every kind of record and the photo bytes into an empty store', async () => {
    const file = await exportEncrypted(store, PASSPHRASE, { iterations: FAST })
    const contents = await readBackup(file, PASSPHRASE)
    expect(contents.format).toBe('encrypted')

    const target = await newStore()
    const report = await restoreBackup(target.store, contents)

    for (const kind of RECORD_KINDS as RecordKind[]) {
      if (kind === 'settings') continue
      expect(await target.store.list(kind)).toEqual(await store.list(kind))
    }
    expect(await target.store.get('profile', 'walt')).toEqual(await store.get('profile', 'walt'))
    expect(await target.store.getPhotoBytes('p1')).toEqual(BYTES)

    const { apiKey: _key, ...originalSettings } = await store.getSettings()
    const restored = await target.store.getSettings()
    expect(restored).toEqual(originalSettings)

    expect(report.counts).toEqual({
      profile: 1,
      visit: 2,
      note: 1,
      srtTarget: 1,
      distressEvent: 1,
      learnedFact: 1,
      photo: 1,
      settings: 1,
    })
    expect(report.photoCount).toBe(1)
    expect(report.skipped).toEqual([])
  })
})

describe('the API key', () => {
  it('is left out of an encrypted backup by default', async () => {
    const contents = await readBackup(
      await exportEncrypted(store, PASSPHRASE, { iterations: FAST }),
      PASSPHRASE
    )
    const target = await newStore()
    await restoreBackup(target.store, contents)
    expect((await target.store.getSettings()).apiKey).toBeUndefined()
    expect((await target.store.getSettings()).caretakerName).toBe('Jamie')
  })

  it('is carried when includeApiKey is true', async () => {
    const contents = await readBackup(
      await exportEncrypted(store, PASSPHRASE, { iterations: FAST, includeApiKey: true }),
      PASSPHRASE
    )
    const target = await newStore()
    await restoreBackup(target.store, contents)
    expect((await target.store.getSettings()).apiKey).toBe(API_KEY)
  })

  it('keeps the device key when the backup has none', async () => {
    const contents = await readBackup(
      await exportEncrypted(store, PASSPHRASE, { iterations: FAST }),
      PASSPHRASE
    )
    const target = await newStore()
    await target.store.saveSettings({ apiKey: 'sk-ant-test-device-key' })
    await restoreBackup(target.store, contents)
    expect((await target.store.getSettings()).apiKey).toBe('sk-ant-test-device-key')
  })
})

describe('readBackup errors', () => {
  it('rejects text that is not JSON, another app, or an array', async () => {
    await expectBackupError(() => readBackup('hello there'), 'not-keepsake')
    await expectBackupError(() => readBackup(JSON.stringify({ app: 'other' })), 'not-keepsake')
    await expectBackupError(() => readBackup('[]'), 'not-keepsake')
  })

  it('asks for a passphrase when an encrypted file is opened without one', async () => {
    const file = await exportEncrypted(store, PASSPHRASE, { iterations: FAST })
    await expectBackupError(() => readBackup(file), 'needs-passphrase')
  })

  it('reports a wrong passphrase', async () => {
    const file = await exportEncrypted(store, PASSPHRASE, { iterations: FAST })
    await expectBackupError(() => readBackup(file, 'not it'), 'wrong-passphrase')
  })

  it('treats a tampered ciphertext as a wrong passphrase', async () => {
    const file = JSON.parse(await exportEncrypted(store, PASSPHRASE, { iterations: FAST })) as {
      box: { ct: string }
    }
    const ct = file.box.ct
    file.box.ct = `${ct.slice(0, 10)}${ct[10] === 'A' ? 'B' : 'A'}${ct.slice(11)}`
    await expectBackupError(() => readBackup(JSON.stringify(file), PASSPHRASE), 'wrong-passphrase')
  })

  it('rejects a file from a newer version', async () => {
    const file = JSON.parse(await exportPlain(store)) as Record<string, unknown>
    file.schemaVersion = SCHEMA_VERSION + 1
    await expectBackupError(() => readBackup(JSON.stringify(file)), 'newer-version')
  })

  it('rejects a plain file whose records are not a list', async () => {
    const file = JSON.parse(await exportPlain(store)) as Record<string, unknown>
    file.records = 'oops'
    await expectBackupError(() => readBackup(JSON.stringify(file)), 'damaged')
  })
})

describe('inspectBackup', () => {
  it('tells the three kinds apart', async () => {
    expect(
      inspectBackup(await exportEncrypted(store, PASSPHRASE, { iterations: FAST })).format
    ).toBe('encrypted')
    expect(inspectBackup(await exportPlain(store)).format).toBe('plain')
    expect(inspectBackup(JSON.stringify(legacyBackupFile())).format).toBe('legacy')
  })

  it('throws for junk', () => {
    expect(() => inspectBackup('junk')).toThrow(BackupError)
    expect(() => inspectBackup(JSON.stringify({ app: 'keepsake', format: 'mystery' }))).toThrow(
      BackupError
    )
  })
})

describe('tolerant reading', () => {
  it('lists bad and unknown records as skipped and restores the rest', async () => {
    const file = JSON.parse(await exportPlain(store)) as {
      records: { kind: string; value: Record<string, unknown> }[]
    }
    const badVisit = file.records.find((r) => r.kind === 'visit' && r.value.id === 'v2')
    if (!badVisit) throw new Error('fixture visit missing')
    badVisit.value.id = ''
    file.records.push({ kind: 'mystery', value: {} })

    const contents = await readBackup(JSON.stringify(file))
    expect(contents.skipped).toHaveLength(2)
    expect(contents.skipped.join(' ')).toContain('mystery')
    expect(contents.skipped.join(' ')).toContain('visit')

    const target = await newStore()
    const report = await restoreBackup(target.store, contents)
    expect(report.skipped).toHaveLength(2)
    expect((await target.store.list('visit')).map((v) => v.id)).toEqual(['v1'])
    expect(await target.store.get('profile', 'walt')).toBeDefined()
  })
})

describe('merge and replace', () => {
  async function backupOfB(): Promise<string> {
    const other = await newStore()
    await other.store.save('profile', profile('june', 'June', 'Kept bees behind the barn'))
    return exportPlain(other.store)
  }

  it('merge keeps what is on the device and adds the backup', async () => {
    const contents = await readBackup(await backupOfB())
    await restoreBackup(store, contents)
    expect((await store.list('profile')).map((p) => p.id).sort()).toEqual(['june', 'walt'])
    expect(await store.list('visit')).toHaveLength(2)
  })

  it('replace leaves exactly the backup and keeps the PIN', async () => {
    await store.createVault('1234', FAST)
    const contents = await readBackup(await backupOfB())
    await restoreBackup(store, contents, { mode: 'replace' })

    expect(store.status()).toBe('unlocked')
    expect((await store.list('profile')).map((p) => p.id)).toEqual(['june'])
    expect(await store.list('visit')).toEqual([])
    expect(await store.list('photo')).toEqual([])

    store.lock()
    expect(store.status()).toBe('locked')
    expect(await store.unlock('1234')).toBe(true)
  })

  it('points the active profile at one that exists', async () => {
    const other = await newStore()
    await other.store.save('profile', profile('june', 'June', 'Kept bees behind the barn'))
    await other.store.saveSettings({ activeProfileId: 'ghost' })
    const contents = await readBackup(await exportPlain(other.store))

    await restoreBackup(store, contents, { mode: 'replace' })
    expect((await store.getSettings()).activeProfileId).toBe('june')
  })
})

describe('restoring into a store with a vault', () => {
  it('keeps everything sealed on the device', async () => {
    const source = await newStore()
    await fillStore(source.store)
    const contents = await readBackup(await exportPlain(source.store))

    const target = await newStore()
    await target.store.createVault('1234', FAST)
    await restoreBackup(target.store, contents)

    const stored = await target.adapter.listAll()
    expect(stored.length).toBeGreaterThan(0)
    for (const record of stored) expect(record.plain).toBeUndefined()
    const text = await dump(target.adapter)
    expect(text).not.toContain(STORY)
    expect(text).not.toContain(LINE)
    expect((await target.store.get('profile', 'walt'))?.lifeStory[0]?.text).toBe(STORY)
    expect(await target.store.getPhotoBytes('p1')).toEqual(BYTES)
  })

  it('rejects while locked and changes nothing', async () => {
    await store.createVault('1234', FAST)
    const contents = await readBackup(await exportPlain(store))
    store.lock()
    const before = await dump(adapter)

    await expect(restoreBackup(store, contents)).rejects.toBeInstanceOf(LockedError)
    expect(await dump(adapter)).toBe(before)
  })
})

describe('old-format backup', () => {
  it('is read as legacy and restores Walt and his visits', async () => {
    const contents = await readBackup(JSON.stringify(legacyBackupFile()))
    expect(contents.format).toBe('legacy')

    const target = await newStore()
    await restoreBackup(target.store, contents)
    const profiles = await target.store.list('profile')
    expect(profiles).toHaveLength(1)
    expect(profiles[0]?.preferredName).toContain('Walt')
    expect((await target.store.list('visit')).length).toBeGreaterThan(0)
  })
})

describe('photos without pixels', () => {
  it('does not create a photo record in an empty store and says so', async () => {
    const contents = await readBackup(await exportPlain(store, { includePhotos: false }))
    const target = await newStore()
    const report = await restoreBackup(target.store, contents)
    expect(await target.store.list('photo')).toEqual([])
    expect(report.photoCount).toBe(0)
    expect(report.skipped.join(' ')).toContain('photo')
  })

  it('keeps the existing photo and its bytes when merged onto the original store', async () => {
    const contents = await readBackup(await exportPlain(store, { includePhotos: false }))
    await restoreBackup(store, contents)
    expect(await store.list('photo')).toHaveLength(1)
    expect(await store.getPhotoBytes('p1')).toEqual(BYTES)
  })
})

describe('file names', () => {
  it('names files by date', () => {
    const when = new Date('2026-11-16T10:00:00Z')
    expect(backupFileName('encrypted', when)).toBe('keepsake-backup-2026-11-16.keepsake')
    expect(backupFileName('plain', when)).toBe('keepsake-export-2026-11-16.json')
  })
})

describe('isDeleteConfirmation', () => {
  it('accepts the phrase in any case with spaces around it', () => {
    expect(isDeleteConfirmation(DELETE_CONFIRMATION)).toBe(true)
    expect(isDeleteConfirmation('delete everything')).toBe(true)
    expect(isDeleteConfirmation('  Delete Everything ')).toBe(true)
  })

  it('rejects anything else', () => {
    for (const typed of ['', 'delete', 'yes']) expect(isDeleteConfirmation(typed)).toBe(false)
  })
})

describe('deleteEverything', () => {
  function fakeEnv() {
    const local = fakeStorage({
      'keepsake:profiles': '[]',
      'keepsake:settings': '{}',
      'other-app': 'keep me',
    })
    const session = fakeStorage({ 'keepsake:unlocked': '1', 'other-session': 'keep me' })
    return { local, session, env: { localStorage: local, sessionStorage: session } }
  }

  it('does nothing with the wrong phrase', async () => {
    const { local, env } = fakeEnv()
    const before = await dump(adapter)
    await expect(deleteEverything(store, 'delete', env)).rejects.toBeInstanceOf(NotConfirmedError)
    await expect(deleteEverything(store, '', env)).rejects.toBeInstanceOf(NotConfirmedError)
    expect(await dump(adapter)).toBe(before)
    expect(local.map.has('keepsake:profiles')).toBe(true)
  })

  it('erases the store, the PIN, settings, and old-app keys but not other keys', async () => {
    await store.createVault('1234', FAST)
    const { local, session, env } = fakeEnv()
    await deleteEverything(store, 'Delete Everything', env)

    expect(await adapter.listAll()).toEqual([])
    expect(store.status()).toBe('none')
    const settings = await store.getSettings()
    expect(settings.apiKey).toBeUndefined()
    expect(settings.caretakerName).toBeUndefined()
    expect([...local.map.keys()]).toEqual(['other-app'])
    expect([...session.map.keys()]).toEqual(['other-session'])
  })

  it('works while locked', async () => {
    await store.createVault('1234', FAST)
    store.lock()
    const { env } = fakeEnv()
    await deleteEverything(store, DELETE_CONFIRMATION, env)
    expect(await adapter.listAll()).toEqual([])
    expect(store.status()).toBe('none')
  })
})
