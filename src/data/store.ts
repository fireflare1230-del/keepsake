/**
 * KeepsakeStore: the typed, validated, encrypted front door to all data.
 *
 * Screens and the Lane engine talk to this class only. It:
 *  - checks every record against its zod schema going in and coming out,
 *  - upgrades older records on read (migration runner),
 *  - encrypts everything once the caretaker has set a PIN or passphrase,
 *  - holds the unlocked key in memory only, so closing the tab locks it.
 *
 * Vault states:
 *   none      no PIN set yet; records are stored unencrypted
 *   locked    a PIN exists and has not been entered this session
 *   unlocked  the PIN was entered; reads and writes work
 */
import {
  KDF_ITERATIONS,
  WrongPassphraseError,
  createVault,
  open,
  openJson,
  passphraseStrength,
  rewrapVault,
  seal,
  sealJson,
  unlockVault,
  type VaultMeta,
} from './crypto'
import { upgradeRecord } from './migrations/recordMigrations'
import {
  RECORD_KINDS,
  RECORD_SCHEMAS,
  SCHEMA_VERSION,
  SETTINGS_ID,
  recordId,
  recordProfileId,
  type AppSettings,
  type PhotoMeta,
  type RecordInput,
  type RecordKind,
  type RecordOf,
} from './schemas'
import { recordKey, type StorageAdapter, type StoredRecord, type WriteBatch } from './storage/adapter'

export type VaultStatus = 'none' | 'locked' | 'unlocked'

export const META_VAULT = 'vault'
/**
 * The old app's PIN hash, kept only until a real PIN exists. It is weak (an
 * unsalted hash), so any new PIN, however it is set, deletes it.
 */
export const META_LEGACY_PIN = 'legacyPinHash'

export class LockedError extends Error {
  constructor() {
    super('Keepsake is locked. Enter the caretaker PIN to continue.')
    this.name = 'LockedError'
  }
}

/** A record that could not be read. Reported, never silently dropped. */
export interface StoreProblem {
  key: string
  reason: string
}

export type SaveItem = { [K in RecordKind]: { kind: K; value: RecordInput<K> } }[RecordKind]

/** The pixels of one photo, matched to its `photo` record by id. */
export interface PhotoBytes {
  id: string
  bytes: Uint8Array<ArrayBuffer>
}

type MetaChanges = Pick<WriteBatch, 'setMeta' | 'deleteMeta'>

export interface ImportOptions extends MetaChanges {
  /** Remove every record that is not part of this import. The PIN is kept. */
  replace?: boolean
}

export class KeepsakeStore {
  private key: CryptoKey | null = null
  /** Unreadable records met while listing, for the caretaker's eyes only. */
  readonly problems: StoreProblem[] = []

  private constructor(
    readonly adapter: StorageAdapter,
    private vault: VaultMeta | undefined
  ) {}

  static async open(adapter: StorageAdapter): Promise<KeepsakeStore> {
    return new KeepsakeStore(adapter, await adapter.getMeta<VaultMeta>(META_VAULT))
  }

  /* --------------------------------- vault -------------------------------- */

  status(): VaultStatus {
    if (!this.vault) return 'none'
    return this.key ? 'unlocked' : 'locked'
  }

  /**
   * Set the first PIN/passphrase. Every existing record is encrypted in one
   * all-or-nothing write, so a crash can never leave half the data sealed.
   */
  async createVault(
    passphrase: string,
    iterations = KDF_ITERATIONS,
    extra: MetaChanges = {}
  ): Promise<void> {
    if (this.vault) throw new Error('A PIN is already set. Use changePassphrase instead.')
    assertUsablePassphrase(passphrase)
    const { meta, key } = await createVault(passphrase, iterations)
    const sealed: StoredRecord[] = []
    for (const record of await this.adapter.listAll()) {
      sealed.push(await this.sealExisting(record, key))
    }
    await this.adapter.write({
      put: sealed,
      setMeta: { ...extra.setMeta, [META_VAULT]: meta },
      deleteMeta: [...new Set([...(extra.deleteMeta ?? []), META_LEGACY_PIN])],
    })
    this.vault = meta
    this.key = key
  }

  /**
   * Returns false for a wrong PIN. There is no lockout after wrong tries, but
   * a forgotten PIN cannot be reset: the way back is a backup file, or
   * "delete everything" and start again.
   */
  async unlock(passphrase: string): Promise<boolean> {
    if (!this.vault) return true
    try {
      this.key = await unlockVault(this.vault, passphrase)
      return true
    } catch (error) {
      if (error instanceof WrongPassphraseError) return false
      throw error
    }
  }

  /** Forget the key. The data stays on the device, sealed. */
  lock(): void {
    this.key = null
  }

  async changePassphrase(
    oldPassphrase: string,
    newPassphrase: string,
    iterations = KDF_ITERATIONS
  ): Promise<boolean> {
    if (!this.vault) throw new Error('No PIN is set yet.')
    assertUsablePassphrase(newPassphrase)
    try {
      const next = await rewrapVault(this.vault, oldPassphrase, newPassphrase, iterations)
      await this.adapter.write({ setMeta: { [META_VAULT]: next } })
      this.vault = next
      return true
    } catch (error) {
      if (error instanceof WrongPassphraseError) return false
      throw error
    }
  }

  /* -------------------------------- records ------------------------------- */

  async save<K extends RecordKind>(kind: K, value: RecordInput<K>): Promise<RecordOf<K>> {
    const [saved] = await this.saveMany([{ kind, value } as SaveItem])
    return saved as RecordOf<K>
  }

  /** Save several records in one all-or-nothing write. */
  async saveMany(items: SaveItem[], extra: MetaChanges = {}): Promise<unknown[]> {
    return this.writeItems(items, [], extra)
  }

  /**
   * Bring in a whole set of records and photos (a restored backup, or data
   * migrated from the old app) in one all-or-nothing write.
   */
  async importAll(
    items: SaveItem[],
    photos: PhotoBytes[] = [],
    options: ImportOptions = {}
  ): Promise<void> {
    this.assertWritable()
    const { replace, ...meta } = options
    const remove = replace ? (await this.adapter.listAll()).map((record) => record.key) : []
    // The adapter deletes before it puts, so replaced records come straight back.
    await this.writeItems(items, photos, { ...meta, delete: remove })
  }

  /** Every readable record and photo, for backups. Unreadable ones go to `problems`. */
  async exportAll(): Promise<{ items: SaveItem[]; photos: PhotoBytes[] }> {
    this.assertReadable()
    const items: SaveItem[] = []
    const photos: PhotoBytes[] = []
    for (const kind of RECORD_KINDS) {
      for (const value of await this.list(kind)) items.push({ kind, value } as SaveItem)
    }
    for (const item of items) {
      if (item.kind !== 'photo') continue
      try {
        const bytes = await this.getPhotoBytes(item.value.id)
        if (bytes) photos.push({ id: item.value.id, bytes })
      } catch (error) {
        this.reportProblem(recordKey('photo', item.value.id), error)
      }
    }
    return { items, photos }
  }

  /**
   * Erase every record, the PIN, and all settings on this device. Works even
   * while locked, so a forgotten PIN can never trap someone: they can start
   * again (and restore a backup file if they have one).
   */
  async wipe(): Promise<void> {
    await this.adapter.clear()
    this.vault = undefined
    this.key = null
    this.problems.length = 0
  }

  private async writeItems(
    items: SaveItem[],
    photos: PhotoBytes[],
    batch: Omit<WriteBatch, 'put'>
  ): Promise<unknown[]> {
    this.assertWritable()
    const bytesById = new Map(photos.map((photo) => [photo.id, photo.bytes]))
    const parsed: unknown[] = []
    const put: StoredRecord[] = []
    for (const item of items) {
      const value = this.validate(item.kind, item.value)
      parsed.push(value)
      const stored = await this.toStored(item.kind, value)
      if (item.kind === 'photo') {
        const bytes = bytesById.get(stored.id)
        if (bytes) {
          if (this.key) stored.sealedBytes = await seal(this.key, bytes, `${stored.key}:bytes`)
          else stored.bytes = bytes
        } else {
          // Editing a caption must never throw away the picture itself.
          const existing = await this.adapter.get('photo', stored.id)
          if (existing?.sealedBytes) stored.sealedBytes = existing.sealedBytes
          if (existing?.bytes) stored.bytes = existing.bytes
        }
      }
      put.push(stored)
    }
    await this.adapter.write({ ...batch, put })
    return parsed
  }

  async get<K extends RecordKind>(kind: K, id: string): Promise<RecordOf<K> | undefined> {
    this.assertReadable()
    const stored = await this.adapter.get(kind, id)
    return stored ? this.fromStored(kind, stored) : undefined
  }

  /** Every readable record of a kind. Unreadable ones go to `problems`. */
  async list<K extends RecordKind>(kind: K, profileId?: string): Promise<RecordOf<K>[]> {
    this.assertReadable()
    const out: RecordOf<K>[] = []
    for (const stored of await this.adapter.list(kind, profileId)) {
      try {
        out.push(await this.fromStored(kind, stored))
      } catch (error) {
        this.reportProblem(stored.key, error)
      }
    }
    return out
  }

  private reportProblem(key: string, error: unknown): void {
    if (this.problems.some((p) => p.key === key)) return
    this.problems.push({ key, reason: describe(error) })
  }

  async remove(kind: RecordKind, id: string): Promise<void> {
    this.assertWritable()
    await this.adapter.write({ delete: [recordKey(kind, id)] })
  }

  /** Delete a person and everything that belongs to them. */
  async removeProfile(profileId: string): Promise<void> {
    this.assertWritable()
    const keys = (await this.adapter.listAll())
      .filter((record) => record.profileId === profileId)
      .map((record) => record.key)
    const settings = await this.getSettings()
    const unreadable = settings.legacy?.unreadable
    const kept = Array.isArray(unreadable)
      ? unreadable.filter((entry) => !belongsTo(entry, profileId))
      : unreadable
    const changed =
      settings.activeProfileId === profileId ||
      (Array.isArray(unreadable) && Array.isArray(kept) && kept.length !== unreadable.length)
    const put = changed
      ? [
          await this.toStored('settings', {
            ...settings,
            activeProfileId: settings.activeProfileId === profileId ? undefined : settings.activeProfileId,
            legacy: settings.legacy ? { ...settings.legacy, unreadable: kept } : undefined,
          }),
        ]
      : []
    await this.adapter.write({ delete: keys, put })
  }

  /* -------------------------------- settings ------------------------------ */

  async getSettings(): Promise<AppSettings> {
    return (await this.get('settings', SETTINGS_ID)) ?? RECORD_SCHEMAS.settings.parse({})
  }

  async saveSettings(patch: Partial<RecordInput<'settings'>>): Promise<AppSettings> {
    return this.save('settings', { ...(await this.getSettings()), ...patch })
  }

  /* --------------------------------- photos ------------------------------- */

  async savePhoto(
    meta: RecordInput<'photo'>,
    bytes: Uint8Array<ArrayBuffer>
  ): Promise<PhotoMeta> {
    this.assertWritable()
    const value = this.validate('photo', meta)
    const stored = await this.toStored('photo', value)
    const aad = `${stored.key}:bytes`
    if (this.key) stored.sealedBytes = await seal(this.key, bytes, aad)
    else stored.bytes = bytes
    await this.adapter.write({ put: [stored] })
    return value
  }

  async getPhotoBytes(id: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    this.assertReadable()
    const stored = await this.adapter.get('photo', id)
    if (!stored) return undefined
    if (stored.sealedBytes) return open(this.requireKey(), stored.sealedBytes, `${stored.key}:bytes`)
    return stored.bytes
  }

  /* -------------------------------- internals ----------------------------- */

  private assertReadable(): void {
    if (this.status() === 'locked') throw new LockedError()
  }

  private assertWritable(): void {
    if (this.status() === 'locked') throw new LockedError()
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new LockedError()
    return this.key
  }

  private validate<K extends RecordKind>(kind: K, value: unknown): RecordOf<K> {
    const stamped = { ...(value as Record<string, unknown>), schemaVersion: SCHEMA_VERSION }
    return RECORD_SCHEMAS[kind].parse(stamped) as RecordOf<K>
  }

  private async toStored(kind: RecordKind, value: unknown): Promise<StoredRecord> {
    const fields = value as Record<string, unknown>
    const id = recordId(kind, fields)
    const key = recordKey(kind, id)
    const stored: StoredRecord = {
      key,
      kind,
      id,
      profileId: recordProfileId(kind, fields),
      updatedAt: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    }
    if (this.key) stored.sealed = await sealJson(this.key, value, key)
    else stored.plain = value
    return stored
  }

  private async fromStored<K extends RecordKind>(
    kind: K,
    stored: StoredRecord
  ): Promise<RecordOf<K>> {
    const raw = stored.sealed
      ? await openJson(this.requireKey(), stored.sealed, stored.key)
      : stored.plain
    return RECORD_SCHEMAS[kind].parse(upgradeRecord(kind, raw)) as RecordOf<K>
  }

  /** Turn one unencrypted stored record into its sealed form. */
  private async sealExisting(record: StoredRecord, key: CryptoKey): Promise<StoredRecord> {
    const next: StoredRecord = { ...record }
    if (record.plain !== undefined) {
      next.sealed = await sealJson(key, record.plain, record.key)
      delete next.plain
    }
    if (record.bytes) {
      next.sealedBytes = await seal(key, record.bytes, `${record.key}:bytes`)
      delete next.bytes
    }
    return next
  }
}

/**
 * Does an entry of old-app data kept in `settings.legacy.unreadable`
 * ({ what, value }) belong to this person? Used so deleting a person
 * removes every trace of them.
 */
function belongsTo(entry: unknown, profileId: string): boolean {
  const value = (entry as { value?: unknown } | null)?.value
  if (!value || typeof value !== 'object') return false
  const fields = value as { id?: unknown; profileId?: unknown; visit?: { profileId?: unknown } }
  return fields.id === profileId || fields.profileId === profileId || fields.visit?.profileId === profileId
}

/** A PIN must be at least 4 characters. Longer passphrases are much stronger. */
function assertUsablePassphrase(passphrase: string): void {
  if (passphraseStrength(passphrase) === 'too-short') {
    throw new Error('A PIN needs at least 4 characters.')
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
