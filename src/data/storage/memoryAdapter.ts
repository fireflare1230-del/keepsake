import { recordKey, type StorageAdapter, type StoredRecord, type WriteBatch } from './adapter'

/**
 * Keeps everything in memory. Used by tests, and as a last resort when a
 * browser refuses IndexedDB (some private-browsing modes), so the app can
 * still run for the session instead of showing a blank page.
 */
export class MemoryStorageAdapter implements StorageAdapter {
  private records = new Map<string, StoredRecord>()
  private meta = new Map<string, unknown>()
  /**
   * Tests use the default (`true`) to stand in for a real database. The
   * app's last-resort fallback passes `false`, which is the honest answer.
   */
  readonly persistent: boolean

  constructor(options: { persistent?: boolean } = {}) {
    this.persistent = options.persistent ?? true
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    const value = this.meta.get(key)
    return value === undefined ? undefined : (structuredClone(value) as T)
  }

  async get(kind: string, id: string): Promise<StoredRecord | undefined> {
    const record = this.records.get(recordKey(kind, id))
    return record ? structuredClone(record) : undefined
  }

  async list(kind: string, profileId?: string): Promise<StoredRecord[]> {
    return [...this.records.values()]
      .filter((r) => r.kind === kind && (profileId === undefined || r.profileId === profileId))
      .map((r) => structuredClone(r))
  }

  async listAll(): Promise<StoredRecord[]> {
    return [...this.records.values()].map((r) => structuredClone(r))
  }

  async write(batch: WriteBatch): Promise<void> {
    // Clone first: if anything cannot be stored, nothing has changed yet.
    const puts = (batch.put ?? []).map((r) => structuredClone(r))
    const metas = Object.entries(batch.setMeta ?? {}).map(
      ([key, value]) => [key, structuredClone(value)] as const
    )
    for (const key of batch.delete ?? []) this.records.delete(key)
    for (const record of puts) this.records.set(record.key, record)
    for (const key of batch.deleteMeta ?? []) this.meta.delete(key)
    for (const [key, value] of metas) this.meta.set(key, value)
  }

  async clear(): Promise<void> {
    this.records.clear()
    this.meta.clear()
  }
}
