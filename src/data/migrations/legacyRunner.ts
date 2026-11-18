/**
 * Moves the old app's data into the new store, safely.
 *
 * The order matters, and each step protects the family's data:
 *
 *  1. READ the old data. Nothing is changed.
 *  2. WRITE the converted records and photos in one all-or-nothing step.
 *  3. VERIFY by reading every record back and comparing it.
 *     If anything differs, the new copy is removed and the old data is
 *     exactly as it was.
 *  4. The old copy is LEFT IN PLACE. It is removed only later, by
 *     `finishLegacyMigration`, after the caretaker has been offered a backup
 *     file (`legacyBackup` in the result below).
 *
 * The old PIN was stored as a simple hash, which cannot become an encryption
 * key. So the migrated data starts out unencrypted (as it always was), and
 * the first time the caretaker types the old PIN, `claimLegacyPin` checks it
 * and turns it into the real key, encrypting everything in one step.
 */
import { KDF_ITERATIONS } from '../crypto'
import { RECORD_SCHEMAS, SCHEMA_VERSION, recordId, type RecordKind } from '../schemas'
import { META_LEGACY_PIN, type KeepsakeStore, type PhotoBytes, type SaveItem } from '../store'
import { recordKey } from '../storage/adapter'
import {
  legacySnapshotToBackup,
  migrateLegacy,
  readLegacySnapshot,
  verifyLegacyPin,
} from './legacy'
import { browserLegacyEnv, clearLegacySource, readLegacyPhotos, type LegacyEnv } from './legacySource'

export const META_LEGACY_MIGRATION = 'legacyMigration'
export { META_LEGACY_PIN }

export interface LegacyMigrationRecord {
  v: 1
  status: 'done'
  at: string
  fromVersion: number
  counts: Partial<Record<RecordKind, number>>
  photoCount: number
  /**
   * Plain-English lines about what could not be carried over. They can name
   * the person, so they are returned to the screen once and never stored:
   * the copy kept in the store's unencrypted "meta" area has this empty.
   */
  skipped: string[]
  skippedCount: number
  /** True once the old, unencrypted copy has been removed from the device. */
  sourceCleared: boolean
}

export type LegacyMigrationOutcome =
  | { status: 'nothing-to-migrate' }
  | { status: 'already-done'; record: LegacyMigrationRecord }
  /** The new store already holds data; nothing was changed. */
  | { status: 'store-not-empty' }
  /** This browser keeps nothing after the tab closes; the old data was left as it is. */
  | { status: 'not-persistent' }
  | { status: 'locked' }
  | { status: 'failed'; reason: string }
  | {
      status: 'migrated'
      record: LegacyMigrationRecord
      /** True when the old app had a PIN: call `claimLegacyPin` at first unlock. */
      needsPin: boolean
      /**
       * The old data as an old-format backup file, to offer as a download.
       * Text only: it holds NO photos. Before `finishLegacyMigration`, also
       * offer `exportEncrypted` of the new store, which does include them.
       */
      legacyBackup: Record<string, unknown>
    }

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return inner
    const source = inner as Record<string, unknown>
    return Object.fromEntries(Object.keys(source).sort().map((key) => [key, source[key]]))
  })
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function itemKey(item: SaveItem): string {
  return recordKey(item.kind, recordId(item.kind, item.value as Record<string, unknown>))
}

async function verifyCopy(
  store: KeepsakeStore,
  items: SaveItem[],
  photos: PhotoBytes[]
): Promise<string | null> {
  for (const item of items) {
    const id = recordId(item.kind, item.value as Record<string, unknown>)
    // Compare against the record exactly as the store saves it: stamped with
    // the current version and with every default filled in.
    const expected = RECORD_SCHEMAS[item.kind].parse({
      ...(item.value as Record<string, unknown>),
      schemaVersion: SCHEMA_VERSION,
    })
    const saved = await store.get(item.kind, id)
    if (!saved || stable(saved) !== stable(expected)) return `${item.kind} ${id} did not match`
  }
  for (const photo of photos) {
    if (!sameBytes(await store.getPhotoBytes(photo.id), photo.bytes)) {
      return `photo ${photo.id} did not match`
    }
  }
  return null
}

/**
 * Bring the old app's data into the new store if there is any and it has not
 * been done yet. Safe to call on every start. Never deletes the old data.
 */
export async function runLegacyMigration(
  store: KeepsakeStore,
  env: LegacyEnv = browserLegacyEnv(),
  now: string = new Date().toISOString()
): Promise<LegacyMigrationOutcome> {
  const done = await store.adapter.getMeta<LegacyMigrationRecord>(META_LEGACY_MIGRATION)
  if (done) return { status: 'already-done', record: done }

  const snapshot = env.localStorage ? readLegacySnapshot(env.localStorage) : null
  if (!snapshot) return { status: 'nothing-to-migrate' }
  // Moving the data into a store that forgets it on closing would put the
  // only good copy at risk. Leave everything where it is.
  if (!store.adapter.persistent) return { status: 'not-persistent' }
  if (store.status() === 'locked') return { status: 'locked' }
  if ((await store.adapter.listAll()).length > 0) return { status: 'store-not-empty' }

  const migrated = migrateLegacy(snapshot, now)
  const items = [...migrated.items]
  const skipped = [...migrated.report.skipped]
  const counts = { ...migrated.report.counts }

  const profileIds = new Set(
    items.flatMap((item) => (item.kind === 'profile' ? [item.value.id] : []))
  )
  const legacyPhotos = await readLegacyPhotos(env)
  skipped.push(...legacyPhotos.skipped)
  const photos: PhotoBytes[] = []
  for (const photo of legacyPhotos.photos) {
    if (!profileIds.has(photo.profileId)) {
      skipped.push('A photo for a profile that no longer exists was left behind.')
      continue
    }
    items.push({
      kind: 'photo',
      value: {
        id: photo.id,
        profileId: photo.profileId,
        caption: photo.caption,
        mime: photo.mime,
        createdAt: photo.createdAt ?? now,
      },
    })
    photos.push({ id: photo.id, bytes: photo.bytes })
  }
  if (photos.length) counts.photo = photos.length

  const record: LegacyMigrationRecord = {
    v: 1,
    status: 'done',
    at: now,
    fromVersion: migrated.report.fromVersion,
    counts,
    photoCount: photos.length,
    skipped,
    skippedCount: skipped.length,
    sourceCleared: false,
  }
  // Only keep the old PIN hash while there is no real key yet.
  const needsPin = !!migrated.legacyPinHash && store.status() === 'none'

  try {
    await store.importAll(items, photos)
  } catch (error) {
    // The write is all-or-nothing, so nothing was saved.
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }

  let mismatch: string | null
  try {
    mismatch = await verifyCopy(store, items, photos)
  } catch (error) {
    mismatch = error instanceof Error ? error.message : String(error)
  }
  if (mismatch) {
    let rollback = ''
    try {
      await store.adapter.write({ delete: items.map(itemKey) })
    } catch (error) {
      rollback = ` Removing the unverified copy also failed: ${error instanceof Error ? error.message : String(error)}`
    }
    return { status: 'failed', reason: `The new copy could not be verified (${mismatch}).${rollback}` }
  }

  // Marked done only after the copy is verified. If this step never happens,
  // the next start finds a non-empty store and changes nothing; the old data
  // is still untouched either way.
  const setMeta: Record<string, unknown> = {
    [META_LEGACY_MIGRATION]: { ...record, skipped: [] },
  }
  if (needsPin) setMeta[META_LEGACY_PIN] = migrated.legacyPinHash
  await store.adapter.write({ setMeta })

  return {
    status: 'migrated',
    record,
    needsPin,
    legacyBackup: legacySnapshotToBackup(snapshot, now),
  }
}

/** Is the app still waiting for the old PIN to be typed once? */
export async function legacyPinPending(store: KeepsakeStore): Promise<boolean> {
  return (await store.adapter.getMeta<string>(META_LEGACY_PIN)) !== undefined
}

/**
 * Check the old PIN and, if it is right, make it (or a new, longer
 * passphrase) the real key. Everything is encrypted in that same step and
 * the old hash is thrown away.
 */
export async function claimLegacyPin(
  store: KeepsakeStore,
  oldPin: string,
  newPassphrase: string = oldPin,
  iterations = KDF_ITERATIONS
): Promise<'ok' | 'wrong-pin' | 'not-needed'> {
  const hash = await store.adapter.getMeta<string>(META_LEGACY_PIN)
  if (hash === undefined || store.status() !== 'none') return 'not-needed'
  if (!(await verifyLegacyPin(oldPin, hash))) return 'wrong-pin'
  await store.createVault(newPassphrase, iterations, { deleteMeta: [META_LEGACY_PIN] })
  return 'ok'
}

/**
 * Remove the old app's unencrypted copy from this device. Call this after a
 * successful migration, once the caretaker has been offered the backup file.
 * Refuses (returns false) unless the migrated profiles can be read back.
 */
export async function finishLegacyMigration(
  store: KeepsakeStore,
  env: LegacyEnv = browserLegacyEnv()
): Promise<boolean> {
  const record = await store.adapter.getMeta<LegacyMigrationRecord>(META_LEGACY_MIGRATION)
  if (!record || store.status() === 'locked' || !store.adapter.persistent) return false
  if (record.sourceCleared) return true
  // Every profile and visit must read back cleanly. (Counts are not compared:
  // the caretaker may have deleted a person on purpose since migrating.)
  await store.list('profile')
  await store.list('visit')
  if (store.problems.length > 0) return false
  await clearLegacySource(env)
  await store.adapter.write({
    setMeta: { [META_LEGACY_MIGRATION]: { ...record, sourceCleared: true } },
  })
  return true
}
