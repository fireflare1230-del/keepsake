/**
 * The storage adapter: the one small interface between Keepsake and
 * wherever its data physically lives.
 *
 * Today there are two implementations: IndexedDB (the real one) and an
 * in-memory one (tests, and a fallback when a browser blocks IndexedDB).
 * A future synced backend would be a third, with no changes above this line.
 *
 * Adapters know nothing about encryption or schemas. They store opaque
 * records and a little plain "meta" (the vault salt, migration status).
 */
import type { SealedBox } from '../crypto'

export interface StoredRecord {
  /** `${kind}:${id}` */
  key: string
  kind: string
  id: string
  /** Kept in the clear so one person's records can be listed or deleted. */
  profileId?: string
  updatedAt: string
  schemaVersion: number
  /** The record itself: `plain` before a PIN is set, `sealed` after. */
  plain?: unknown
  sealed?: SealedBox
  /** Optional binary attachment (photo pixels), plain or sealed the same way. */
  bytes?: Uint8Array<ArrayBuffer>
  sealedBytes?: SealedBox
}

/** One all-or-nothing change. Either every part is saved or none is. */
export interface WriteBatch {
  put?: StoredRecord[]
  delete?: string[]
  setMeta?: Record<string, unknown>
  deleteMeta?: string[]
}

export interface StorageAdapter {
  /**
   * False when nothing survives closing the tab. Anything that deletes the
   * only other copy of the family's data (finishing the old-app migration)
   * must refuse to run on a store that is not persistent.
   */
  readonly persistent: boolean
  getMeta<T>(key: string): Promise<T | undefined>
  get(kind: string, id: string): Promise<StoredRecord | undefined>
  /** All records of a kind, optionally only one person's. */
  list(kind: string, profileId?: string): Promise<StoredRecord[]>
  listAll(): Promise<StoredRecord[]>
  write(batch: WriteBatch): Promise<void>
  /** Remove every record and all meta. */
  clear(): Promise<void>
}

export function recordKey(kind: string, id: string): string {
  return `${kind}:${id}`
}
