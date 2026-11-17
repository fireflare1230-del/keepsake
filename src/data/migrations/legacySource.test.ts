// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { fakeStorage } from '../../test/fixtures/legacy'
import {
  LEGACY_PHOTO_DB,
  clearLegacySource,
  hasLegacySource,
  readLegacyPhotos,
  type LegacyEnv,
} from './legacySource'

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
  }
}

function wait(req: IDBRequest | IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    if ('oncomplete' in req) {
      req.oncomplete = () => resolve()
      req.onerror = () => reject(req.error)
    } else {
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    }
  })
}

/** Create the old photo database with the given rows (or with no `photos` store). */
async function seedPhotoDb(
  idb: IDBFactory,
  rows: Record<string, unknown>[],
  withStore = true
): Promise<void> {
  const open = idb.open(LEGACY_PHOTO_DB, 1)
  open.onupgradeneeded = () => {
    if (withStore) {
      const store = open.result.createObjectStore('photos', { keyPath: 'id' })
      store.createIndex('byProfile', 'profileId')
    } else {
      open.result.createObjectStore('other')
    }
  }
  await wait(open)
  const db = open.result
  if (withStore && rows.length) {
    const tx = db.transaction('photos', 'readwrite')
    for (const row of rows) tx.objectStore('photos').put(row)
    await wait(tx)
  }
  db.close()
}

async function dbNames(idb: IDBFactory): Promise<string[]> {
  return (await idb.databases()).map((d) => d.name ?? '')
}

describe('hasLegacySource', () => {
  it('is false for empty storage', () => {
    expect(hasLegacySource({ localStorage: mutableStorage({}) })).toBe(false)
  })

  it('is false when only unrelated keys exist', () => {
    expect(hasLegacySource({ localStorage: mutableStorage({ 'other-app': '1' }) })).toBe(false)
  })

  it('is true when any keepsake key exists', () => {
    const localStorage = mutableStorage({ 'other-app': '1', 'keepsake:settings': '{}' })
    expect(hasLegacySource({ localStorage })).toBe(true)
  })

  it('is false when localStorage is missing from the environment', () => {
    expect(hasLegacySource({})).toBe(false)
  })

  it('works with a read-only fake storage', () => {
    expect(
      hasLegacySource({
        localStorage: { ...fakeStorage({ 'keepsake:app': '{}' }), removeItem: () => {} },
      })
    ).toBe(true)
  })
})

describe('readLegacyPhotos', () => {
  it('returns nothing when indexedDB is missing', async () => {
    expect(await readLegacyPhotos({})).toEqual({ photos: [], skipped: [] })
  })

  it('returns nothing and creates no database when the old one does not exist', async () => {
    const idb = new IDBFactory()
    expect(await readLegacyPhotos({ indexedDB: idb })).toEqual({ photos: [], skipped: [] })
    expect(await dbNames(idb)).not.toContain(LEGACY_PHOTO_DB)
  })

  it('reads rows stored as Uint8Array and ArrayBuffer', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [
      {
        id: 'p1',
        profileId: 'profile-walt',
        caption: 'Walt by the truck',
        createdAt: '2024-02-01T10:00:00.000Z',
        blob: new Uint8Array([1, 2, 3]),
      },
      {
        id: 'p2',
        profileId: 'profile-walt',
        caption: 'Coast road',
        blob: new Uint8Array([9, 8]).buffer,
      },
    ])
    const { photos, skipped } = await readLegacyPhotos({ indexedDB: idb })
    expect(skipped).toEqual([])
    const byId = Object.fromEntries(photos.map((p) => [p.id, p]))
    expect([...byId.p1.bytes]).toEqual([1, 2, 3])
    expect(byId.p1.caption).toBe('Walt by the truck')
    expect(byId.p1.createdAt).toBe('2024-02-01T10:00:00.000Z')
    expect(byId.p1.profileId).toBe('profile-walt')
    expect([...byId.p2.bytes]).toEqual([9, 8])
    expect(byId.p2.createdAt).toBeUndefined()
  })

  it('defaults mime to image/jpeg and caption to an empty string', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [{ id: 'p1', profileId: 'profile-walt', blob: new Uint8Array([5]) }])
    const { photos } = await readLegacyPhotos({ indexedDB: idb })
    expect(photos).toHaveLength(1)
    expect(photos[0].mime).toBe('image/jpeg')
    expect(photos[0].caption).toBe('')
  })

  it('skips rows with no id or no usable blob and says so', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [
      { id: 'good', profileId: 'profile-walt', blob: new Uint8Array([1]) },
      { id: 'no-blob', profileId: 'profile-walt' },
      { id: 'bad-blob', profileId: 'profile-walt', blob: 'not bytes' },
    ])
    const { photos, skipped } = await readLegacyPhotos({ indexedDB: idb })
    expect(photos.map((p) => p.id)).toEqual(['good'])
    expect(skipped).toHaveLength(2)
    expect(skipped.every((line) => line.length > 0)).toBe(true)
  })

  it('skips a row whose id is not text', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [{ id: 42, profileId: 'profile-walt', blob: new Uint8Array([1]) }])
    const { photos, skipped } = await readLegacyPhotos({ indexedDB: idb })
    expect(photos).toEqual([])
    expect(skipped).toHaveLength(1)
  })

  it('gives an empty result, without throwing, when the database has no photos store', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [], false)
    await expect(readLegacyPhotos({ indexedDB: idb })).resolves.toEqual({ photos: [], skipped: [] })
    // An existing database is left alone.
    expect(await dbNames(idb)).toContain(LEGACY_PHOTO_DB)
  })

  it('never throws when the factory is broken, and reports it', async () => {
    const broken = {
      open: () => {
        throw new Error('blocked')
      },
    } as unknown as IDBFactory
    const { photos, skipped } = await readLegacyPhotos({ indexedDB: broken })
    expect(photos).toEqual([])
    expect(skipped).toHaveLength(1)
  })
})

describe('clearLegacySource', () => {
  it('removes only keepsake keys from both storages and deletes the photo database', async () => {
    const idb = new IDBFactory()
    await seedPhotoDb(idb, [{ id: 'p1', profileId: 'profile-walt', blob: new Uint8Array([1]) }])
    const localStorage = mutableStorage({
      'keepsake:profiles': '[]',
      'keepsake:visits:profile-walt': '[]',
      'other-app': 'keep me',
    })
    const sessionStorage = mutableStorage({ 'keepsake:unlocked': '1', 'other-session': 'x' })
    await clearLegacySource({ localStorage, sessionStorage, indexedDB: idb })
    expect(localStorage.remaining()).toEqual(['other-app'])
    expect(sessionStorage.remaining()).toEqual(['other-session'])
    expect(await dbNames(idb)).not.toContain(LEGACY_PHOTO_DB)
  })

  it('does not throw when storages or indexedDB are missing', async () => {
    await expect(clearLegacySource({})).resolves.toBeUndefined()
    const localStorage = mutableStorage({ 'keepsake:app': '{}' })
    await expect(clearLegacySource({ localStorage })).resolves.toBeUndefined()
    expect(localStorage.remaining()).toEqual([])
  })

  it('does not throw when deleting the database fails', async () => {
    const env: LegacyEnv = {
      indexedDB: {
        deleteDatabase: () => {
          throw new Error('nope')
        },
      } as unknown as IDBFactory,
    }
    // deleteDatabase throwing synchronously is outside the request, but must not crash callers.
    await expect(clearLegacySource(env)).resolves.toBeUndefined()
  })
})
