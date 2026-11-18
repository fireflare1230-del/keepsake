import { openDB, type IDBPDatabase } from 'idb'
import type { StorageAdapter, StoredRecord, WriteBatch } from './adapter'

export const DB_NAME = 'keepsake'
const DB_VERSION = 1
const RECORDS = 'records'
const META = 'meta'

/**
 * The real storage: one IndexedDB database on this device.
 *
 *   records  every profile, visit, note, photo... keyed by `${kind}:${id}`
 *   meta     small plain values (vault salt, migration status)
 */
export class IdbStorageAdapter implements StorageAdapter {
  readonly persistent = true
  private dbPromise: Promise<IDBPDatabase> | null = null

  constructor(private readonly name: string = DB_NAME) {}

  private db(): Promise<IDBPDatabase> {
    this.dbPromise ??= openDB(this.name, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(RECORDS)) {
          const store = db.createObjectStore(RECORDS, { keyPath: 'key' })
          store.createIndex('byKind', 'kind')
          store.createIndex('byKindProfile', ['kind', 'profileId'])
        }
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
      },
    })
    return this.dbPromise
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db()).get(META, key) as Promise<T | undefined>
  }

  async get(kind: string, id: string): Promise<StoredRecord | undefined> {
    return (await this.db()).get(RECORDS, `${kind}:${id}`) as Promise<StoredRecord | undefined>
  }

  async list(kind: string, profileId?: string): Promise<StoredRecord[]> {
    const db = await this.db()
    if (profileId === undefined) return db.getAllFromIndex(RECORDS, 'byKind', kind)
    return db.getAllFromIndex(RECORDS, 'byKindProfile', [kind, profileId])
  }

  async listAll(): Promise<StoredRecord[]> {
    return (await this.db()).getAll(RECORDS)
  }

  async write(batch: WriteBatch): Promise<void> {
    const db = await this.db()
    // One transaction over both stores: IndexedDB rolls it all back on error.
    const tx = db.transaction([RECORDS, META], 'readwrite')
    const records = tx.objectStore(RECORDS)
    const meta = tx.objectStore(META)
    const work: Promise<unknown>[] = []
    try {
      for (const key of batch.delete ?? []) work.push(records.delete(key))
      for (const record of batch.put ?? []) work.push(records.put(record))
      for (const key of batch.deleteMeta ?? []) work.push(meta.delete(key))
      for (const [key, value] of Object.entries(batch.setMeta ?? {})) work.push(meta.put(value, key))
    } catch (error) {
      // A request can fail before it is even queued (a value that cannot be
      // stored). Abort, or IndexedDB would commit the requests queued so far.
      tx.abort()
      await Promise.allSettled([...work, tx.done])
      throw error
    }
    await Promise.all([...work, tx.done])
  }

  async clear(): Promise<void> {
    const db = await this.db()
    const tx = db.transaction([RECORDS, META], 'readwrite')
    await Promise.all([tx.objectStore(RECORDS).clear(), tx.objectStore(META).clear(), tx.done])
  }

  /** Close the connection (tests, and before deleting the database). */
  async close(): Promise<void> {
    if (!this.dbPromise) return
    ;(await this.dbPromise).close()
    this.dbPromise = null
  }
}
