// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { toBase64 } from './crypto'
import { SCHEMA_VERSION, type RecordInput } from './schemas'
import type { StoredRecord } from './storage/adapter'
import { MemoryStorageAdapter } from './storage/memoryAdapter'
import { KeepsakeStore, LockedError } from './store'

// setup.ts clears browser storage after every test; the node environment has none.
beforeAll(() => {
  if (typeof localStorage === 'undefined') {
    const stub = { clear: () => undefined }
    vi.stubGlobal('localStorage', stub)
    vi.stubGlobal('sessionStorage', stub)
  }
})

const FAST = 1000
const NOW = '2025-01-01T00:00:00.000Z'
const API_KEY = 'sk-ant-test-not-real'
const STORY = 'Hauled frozen peaches from Georgia to Chicago every October'
const LINE = 'The best coffee was at the Dixie diner outside Memphis'

function walt(overrides: Partial<RecordInput<'profile'>> = {}): RecordInput<'profile'> {
  return {
    id: 'walt',
    name: 'Walter Example',
    preferredName: 'Walt',
    birthYear: 1941,
    lifeStory: [
      { id: 's1', section: 'work', text: STORY, source: 'caretaker', createdAt: NOW, updatedAt: NOW },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function visit(id: string, profileId = 'walt'): RecordInput<'visit'> {
  return {
    id,
    profileId,
    startedAt: NOW,
    transcript: [{ role: 'person', text: LINE, ts: NOW }],
  }
}

function photoMeta(id = 'p1', profileId = 'walt'): RecordInput<'photo'> {
  return { id, profileId, caption: 'Truck stop', createdAt: NOW }
}

function srtTarget(overrides: Partial<RecordInput<'srtTarget'>> = {}): RecordInput<'srtTarget'> {
  return {
    id: 't1',
    profileId: 'walt',
    answer: 'Jamie',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function note(id: string, profileId = 'walt'): RecordInput<'note'> {
  return { id, profileId, text: 'Liked the harmonica today', createdAt: NOW, updatedAt: NOW }
}

/** Everything the adapter holds, as one searchable string. */
async function dump(adapter: MemoryStorageAdapter): Promise<string> {
  const records = await adapter.listAll()
  const meta = await adapter.getMeta('vault')
  const text = JSON.stringify({ records, meta }, (_k, v: unknown) =>
    v instanceof Uint8Array ? `b64:${toBase64(v)}` : v
  )
  // Also expose raw bytes as text, in case something is stored unencrypted as bytes.
  const raw = records
    .flatMap((r) => [r.bytes, r.sealedBytes?.ct, r.sealed?.ct])
    .map((b) => (b ? String.fromCharCode(...b) : ''))
    .join('|')
  return `${text}\n${raw}`
}

let adapter: MemoryStorageAdapter
let store: KeepsakeStore

beforeEach(async () => {
  adapter = new MemoryStorageAdapter()
  store = await KeepsakeStore.open(adapter)
})

describe('without a vault', () => {
  it('starts with status none and stores records as plain with a schemaVersion', async () => {
    expect(store.status()).toBe('none')
    await store.save('profile', walt())
    expect((await store.get('profile', 'walt'))?.preferredName).toBe('Walt')
    expect(await store.list('profile')).toHaveLength(1)

    const stored = await adapter.get('profile', 'walt')
    expect(stored?.plain).toBeDefined()
    expect(stored?.sealed).toBeUndefined()
    expect(stored?.schemaVersion).toBe(SCHEMA_VERSION)
  })

  it('returns undefined and an empty list when nothing is saved', async () => {
    expect(await store.get('profile', 'walt')).toBeUndefined()
    expect(await store.list('visit')).toEqual([])
  })
})

describe('createVault', () => {
  it('encrypts every existing record in place and leaks nothing in clear', async () => {
    await store.save('profile', walt())
    await store.save('visit', visit('v1'))
    await store.saveSettings({ apiKey: API_KEY })
    await store.savePhoto(photoMeta(), new Uint8Array([1, 2, 3]))

    await store.createVault('walt-1941', FAST)
    expect(store.status()).toBe('unlocked')

    const records = await adapter.listAll()
    expect(records).toHaveLength(4)
    for (const r of records) {
      expect(r.sealed).toBeDefined()
      expect(r.plain).toBeUndefined()
      expect(r.bytes).toBeUndefined()
    }
    const text = await dump(adapter)
    for (const secret of [STORY, 'Walt', 'Walter Example', LINE, API_KEY, 'Truck stop']) {
      expect(text).not.toContain(secret)
    }

    expect((await store.get('profile', 'walt'))?.lifeStory[0]?.text).toBe(STORY)
    expect((await store.list('visit'))[0]?.transcript[0]?.text).toBe(LINE)
    expect((await store.getSettings()).apiKey).toBe(API_KEY)
  })

  it('works on an empty store and refuses a second vault', async () => {
    await store.createVault('1234', FAST)
    expect(store.status()).toBe('unlocked')
    await expect(store.createVault('5678', FAST)).rejects.toThrow()
  })
})

describe('lock and unlock', () => {
  beforeEach(async () => {
    await store.save('profile', walt())
    await store.createVault('walt-1941', FAST)
  })

  it('throws LockedError for reads and writes while locked', async () => {
    store.lock()
    expect(store.status()).toBe('locked')
    await expect(store.get('profile', 'walt')).rejects.toBeInstanceOf(LockedError)
    await expect(store.list('profile')).rejects.toBeInstanceOf(LockedError)
    await expect(store.save('profile', walt())).rejects.toBeInstanceOf(LockedError)
    await expect(store.remove('profile', 'walt')).rejects.toBeInstanceOf(LockedError)
    await expect(store.getSettings()).rejects.toBeInstanceOf(LockedError)
  })

  it('stays locked for a wrong passphrase and opens for the right one', async () => {
    store.lock()
    expect(await store.unlock('wrong')).toBe(false)
    expect(store.status()).toBe('locked')
    expect(await store.unlock('walt-1941')).toBe(true)
    expect(store.status()).toBe('unlocked')
    expect((await store.get('profile', 'walt'))?.preferredName).toBe('Walt')
  })

  it('starts locked in a new store over the same adapter', async () => {
    const reopened = await KeepsakeStore.open(adapter)
    expect(reopened.status()).toBe('locked')
    await expect(reopened.list('profile')).rejects.toBeInstanceOf(LockedError)
  })
})

describe('changePassphrase', () => {
  beforeEach(async () => {
    await store.save('profile', walt())
    await store.createVault('old-pass', FAST)
  })

  it('returns false and changes nothing for a wrong old passphrase', async () => {
    const before = await adapter.getMeta('vault')
    expect(await store.changePassphrase('wrong', 'new-pass', FAST)).toBe(false)
    expect(await adapter.getMeta('vault')).toEqual(before)
    const fresh = await KeepsakeStore.open(adapter)
    expect(await fresh.unlock('old-pass')).toBe(true)
  })

  it('switches to the new passphrase and keeps old records readable', async () => {
    expect(await store.changePassphrase('old-pass', 'new-pass', FAST)).toBe(true)
    const fresh = await KeepsakeStore.open(adapter)
    expect(await fresh.unlock('old-pass')).toBe(false)
    expect(await fresh.unlock('new-pass')).toBe(true)
    expect((await fresh.get('profile', 'walt'))?.preferredName).toBe('Walt')
  })

  it('throws when there is no vault yet', async () => {
    const plain = await KeepsakeStore.open(new MemoryStorageAdapter())
    await expect(plain.changePassphrase('a', 'b', FAST)).rejects.toThrow()
  })
})

describe('validation', () => {
  it('rejects an invalid record and writes nothing', async () => {
    await expect(store.save('profile', walt({ preferredName: '' }))).rejects.toThrow()
    expect(await adapter.listAll()).toEqual([])
  })

  it('saveMany is all-or-nothing when the second item is invalid', async () => {
    await expect(
      store.saveMany([
        { kind: 'profile', value: walt() },
        { kind: 'profile', value: walt({ id: 'bad', preferredName: '' }) },
      ])
    ).rejects.toThrow()
    expect(await adapter.listAll()).toEqual([])
  })

  it('saveMany saves every valid item together', async () => {
    await store.saveMany([
      { kind: 'profile', value: walt() },
      { kind: 'note', value: note('n1') },
    ])
    expect(await adapter.listAll()).toHaveLength(2)
  })

  it('rejects an active SRT target with an empty cue but accepts a draft', async () => {
    await expect(store.save('srtTarget', srtTarget({ status: 'active', cue: '' }))).rejects.toThrow()
    await expect(
      store.save('srtTarget', srtTarget({ status: 'active', cue: '   ' }))
    ).rejects.toThrow()
    expect(await adapter.get('srtTarget', 't1')).toBeUndefined()
    await expect(store.save('srtTarget', srtTarget({ status: 'draft', cue: '' }))).resolves.toBeTruthy()
    await expect(
      store.save('srtTarget', srtTarget({ status: 'active', cue: 'Who helps you today?' }))
    ).resolves.toBeTruthy()
  })
})

describe('tamper and swap protection', () => {
  it('rejects a sealed box copied onto another record, and reports it once', async () => {
    await store.createVault('walt-1941', FAST)
    await store.save('visit', visit('v1'))
    await store.save('visit', visit('v2'))

    const v1 = (await adapter.get('visit', 'v1')) as StoredRecord
    const v2 = (await adapter.get('visit', 'v2')) as StoredRecord
    await adapter.write({ put: [{ ...v2, sealed: v1.sealed }] })

    await expect(store.get('visit', 'v2')).rejects.toThrow()
    const listed = await store.list('visit')
    expect(listed.map((v) => v.id)).toEqual(['v1'])
    expect(store.problems).toHaveLength(1)
    expect(store.problems[0]?.key).toBe('visit:v2')

    await store.list('visit')
    expect(store.problems).toHaveLength(1)
  })

  it('reports a record that fails its schema instead of dropping it silently', async () => {
    await store.save('note', note('n1'))
    const stored = (await adapter.get('note', 'n1')) as StoredRecord
    await adapter.write({ put: [{ ...stored, plain: { id: 'n1', schemaVersion: SCHEMA_VERSION } }] })
    expect(await store.list('note')).toEqual([])
    expect(store.problems).toHaveLength(1)
  })
})

describe('removeProfile', () => {
  it('deletes one person and everything of theirs, and leaves others alone', async () => {
    await store.saveMany([
      { kind: 'profile', value: walt() },
      { kind: 'visit', value: visit('v1') },
      { kind: 'note', value: note('n1') },
      { kind: 'srtTarget', value: srtTarget() },
      { kind: 'photo', value: photoMeta('p1') },
      { kind: 'profile', value: walt({ id: 'june', name: 'June Example', preferredName: 'June' }) },
      { kind: 'visit', value: visit('v9', 'june') },
    ])
    await store.saveSettings({ activeProfileId: 'walt', apiKey: API_KEY })

    await store.removeProfile('walt')

    expect(await store.get('profile', 'walt')).toBeUndefined()
    expect(await store.list('visit', 'walt')).toEqual([])
    expect(await store.list('note')).toEqual([])
    expect(await store.list('srtTarget')).toEqual([])
    expect(await store.list('photo')).toEqual([])
    expect(await store.get('profile', 'june')).toBeDefined()
    expect(await store.list('visit', 'june')).toHaveLength(1)
    const settings = await store.getSettings()
    expect(settings.activeProfileId).toBeUndefined()
    expect(settings.apiKey).toBe(API_KEY)
  })

  it('keeps activeProfileId when it points at someone else', async () => {
    await store.save('profile', walt())
    await store.saveSettings({ activeProfileId: 'june' })
    await store.removeProfile('walt')
    expect((await store.getSettings()).activeProfileId).toBe('june')
  })

  it('does nothing harmful for an unknown profile', async () => {
    await expect(store.removeProfile('nobody')).resolves.toBeUndefined()
  })
})

describe('settings', () => {
  it('returns defaults when nothing is saved', async () => {
    const settings = await store.getSettings()
    expect(settings.laneModel).toBe('claude-haiku-5-5')
    expect(settings.summaryModel).toBe('claude-sonnet-5-5')
    expect(settings.apiKey).toBeUndefined()
  })

  it('persists the API key in plain form with no vault', async () => {
    await store.saveSettings({ apiKey: API_KEY })
    expect((await store.getSettings()).apiKey).toBe(API_KEY)
  })

  it('does not keep the API key in clear once a vault exists', async () => {
    await store.createVault('walt-1941', FAST)
    await store.saveSettings({ apiKey: API_KEY })
    expect((await store.getSettings()).apiKey).toBe(API_KEY)
    expect(await dump(adapter)).not.toContain(API_KEY)
    const stored = await adapter.get('settings', 'app')
    expect(stored?.sealed).toBeDefined()
    expect(stored?.plain).toBeUndefined()
  })
})

describe('photos', () => {
  const pixels = new Uint8Array([10, 20, 30, 40, 50])

  it('round-trips bytes without a vault', async () => {
    await store.savePhoto(photoMeta(), pixels)
    expect(await store.getPhotoBytes('p1')).toEqual(pixels)
    expect((await adapter.get('photo', 'p1'))?.bytes).toBeDefined()
  })

  it('round-trips bytes with a vault, storing them sealed', async () => {
    await store.createVault('walt-1941', FAST)
    await store.savePhoto(photoMeta(), pixels)
    expect(await store.getPhotoBytes('p1')).toEqual(pixels)
    const stored = await adapter.get('photo', 'p1')
    expect(stored?.sealedBytes).toBeDefined()
    expect(stored?.bytes).toBeUndefined()
  })

  it('returns undefined for a missing photo and throws when locked', async () => {
    expect(await store.getPhotoBytes('nope')).toBeUndefined()
    await store.createVault('walt-1941', FAST)
    await store.savePhoto(photoMeta(), pixels)
    store.lock()
    await expect(store.getPhotoBytes('p1')).rejects.toBeInstanceOf(LockedError)
    await expect(store.savePhoto(photoMeta('p2'), pixels)).rejects.toBeInstanceOf(LockedError)
  })

  it('keeps the bytes when only the caption changes', async () => {
    await store.savePhoto(photoMeta(), pixels)
    await store.save('photo', { ...photoMeta(), caption: 'Highway 61' })
    expect(await store.getPhotoBytes('p1')).toEqual(pixels)
    expect((await store.get('photo', 'p1'))?.caption).toBe('Highway 61')
  })

  it('keeps sealed bytes when only the caption changes', async () => {
    await store.createVault('walt-1941', FAST)
    await store.savePhoto(photoMeta(), pixels)
    await store.save('photo', { ...photoMeta(), caption: 'Highway 61' })
    expect(await store.getPhotoBytes('p1')).toEqual(pixels)
  })

  it('seals pre-existing plain photo bytes when a vault is created', async () => {
    await store.savePhoto(photoMeta(), pixels)
    await store.createVault('walt-1941', FAST)
    const stored = await adapter.get('photo', 'p1')
    expect(stored?.sealedBytes).toBeDefined()
    expect(stored?.bytes).toBeUndefined()
    expect(await store.getPhotoBytes('p1')).toEqual(pixels)
  })

  it('rejects invalid photo metadata and writes nothing', async () => {
    await expect(
      store.savePhoto({ ...photoMeta(), id: '' } as RecordInput<'photo'>, pixels)
    ).rejects.toThrow()
    expect(await adapter.listAll()).toEqual([])
  })
})

describe('newer data', () => {
  it('refuses a record saved by a newer version of the app', async () => {
    await adapter.write({
      put: [
        {
          key: 'note:n1',
          kind: 'note',
          id: 'n1',
          profileId: 'walt',
          updatedAt: NOW,
          schemaVersion: SCHEMA_VERSION + 1,
          plain: { ...note('n1'), schemaVersion: SCHEMA_VERSION + 1 },
        },
      ],
    })
    await expect(store.get('note', 'n1')).rejects.toMatchObject({ name: 'NewerDataError' })
  })
})
