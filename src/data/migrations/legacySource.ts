/**
 * The places the OLD app (v1 and v2) kept its data on this device:
 *
 *   localStorage     `keepsake:*` keys (profiles, visits, settings, PIN hash)
 *   sessionStorage   `keepsake:unlocked`
 *   IndexedDB        database `keepsake-photos`, store `photos`
 *
 * This file only reads those places and, when explicitly asked, clears them.
 * The new app's own data lives in the separate IndexedDB database `keepsake`.
 */
import type { PhotoBytes } from '../store'
import { LEGACY_PREFIX } from './legacy'

export const LEGACY_PHOTO_DB = 'keepsake-photos'
const LEGACY_PHOTO_STORE = 'photos'

type KeyValueStorage = Pick<Storage, 'getItem' | 'key' | 'length' | 'removeItem'>

/** Where to look. Tests pass fakes; the app uses the browser's own. */
export interface LegacyEnv {
  localStorage?: KeyValueStorage
  sessionStorage?: KeyValueStorage
  indexedDB?: IDBFactory
}

export interface LegacyPhoto extends PhotoBytes {
  profileId: string
  caption: string
  mime: string
  createdAt?: string
}

/** The browser's storage, tolerating browsers that block access to it. */
export function browserLegacyEnv(): LegacyEnv {
  const safe = <T>(read: () => T): T | undefined => {
    try {
      return read()
    } catch {
      return undefined
    }
  }
  return {
    localStorage: safe(() => globalThis.localStorage),
    sessionStorage: safe(() => globalThis.sessionStorage),
    indexedDB: safe(() => globalThis.indexedDB),
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function toBytes(value: unknown): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (value instanceof Uint8Array) return new Uint8Array(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (value && typeof (value as Blob).arrayBuffer === 'function') {
    return new Uint8Array(await (value as Blob).arrayBuffer())
  }
  return undefined
}

/**
 * Open the old photo database without creating it. Opening a database that
 * does not exist would quietly create an empty one, so a database that was
 * just created by this call is removed again.
 */
async function openLegacyPhotoDb(factory: IDBFactory): Promise<IDBDatabase | null> {
  let created = false
  const open = factory.open(LEGACY_PHOTO_DB)
  open.onupgradeneeded = (event) => {
    if (event.oldVersion === 0) created = true
  }
  const db = await request(open)
  if (created || !db.objectStoreNames.contains(LEGACY_PHOTO_STORE)) {
    db.close()
    if (created) await request(factory.deleteDatabase(LEGACY_PHOTO_DB))
    return null
  }
  return db
}

/** Every photo the old app stored. Never throws: problems go to `skipped`. */
export async function readLegacyPhotos(
  env: LegacyEnv = browserLegacyEnv()
): Promise<{ photos: LegacyPhoto[]; skipped: string[] }> {
  const photos: LegacyPhoto[] = []
  const skipped: string[] = []
  if (!env.indexedDB) return { photos, skipped }
  try {
    const db = await openLegacyPhotoDb(env.indexedDB)
    if (!db) return { photos, skipped }
    try {
      const rows = await request(
        db.transaction(LEGACY_PHOTO_STORE, 'readonly').objectStore(LEGACY_PHOTO_STORE).getAll()
      )
      for (const row of rows as Record<string, unknown>[]) {
        const bytes = await toBytes(row?.blob)
        if (typeof row?.id !== 'string' || typeof row.profileId !== 'string' || !bytes) {
          skipped.push('A photo from the old version could not be read.')
          continue
        }
        const blobType = (row.blob as Blob | undefined)?.type
        photos.push({
          id: row.id,
          profileId: row.profileId,
          caption: typeof row.caption === 'string' ? row.caption : '',
          mime: typeof blobType === 'string' && blobType ? blobType : 'image/jpeg',
          createdAt: typeof row.createdAt === 'string' ? row.createdAt : undefined,
          bytes,
        })
      }
    } finally {
      db.close()
    }
  } catch {
    skipped.push('The photos from the old version could not be opened.')
  }
  return { photos, skipped }
}

/** Is any old-app data still sitting on this device? */
export function hasLegacySource(env: LegacyEnv = browserLegacyEnv()): boolean {
  const storage = env.localStorage
  if (!storage) return false
  for (let i = 0; i < storage.length; i++) {
    if (storage.key(i)?.startsWith(LEGACY_PREFIX)) return true
  }
  return false
}

/**
 * Remove the old app's copy of the data from this device. The old copy is
 * NOT encrypted, so it should go once the new copy is verified and the
 * caretaker has been offered a backup. Callers decide when; see
 * `finishLegacyMigration` in `legacyRunner.ts`.
 */
export async function clearLegacySource(env: LegacyEnv = browserLegacyEnv()): Promise<void> {
  for (const storage of [env.localStorage, env.sessionStorage]) {
    if (!storage) continue
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(LEGACY_PREFIX)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  }
  if (env.indexedDB) {
    try {
      await request(env.indexedDB.deleteDatabase(LEGACY_PHOTO_DB))
    } catch {
      // Nothing more can be done here; the photos stay until the browser allows it.
    }
  }
}
