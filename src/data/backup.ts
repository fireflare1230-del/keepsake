/**
 * Backup, export, restore, and "delete everything".
 *
 * Two kinds of file can be made:
 *
 *  - An ENCRYPTED BACKUP (`.keepsake`). Everything, locked with a passphrase
 *    chosen when the backup is made. This is the recovery path if the PIN is
 *    forgotten or the device is lost. Nobody can open it without the
 *    passphrase, but a short one (like a 4-digit PIN) can be guessed by a
 *    determined person who has the file, so a longer passphrase is better.
 *  - A PLAIN EXPORT (`.json`). Readable by anyone who has the file, so the
 *    caretaker can keep, print, or move their own data. The API key is never
 *    put in a plain export.
 *
 * Restoring accepts both, plus the backup files made by the old app.
 * Nothing in this module talks to the network: files are built in memory and
 * the screen hands them to the browser's own "save file" dialog.
 */
import * as z from 'zod'
import {
  KDF_ITERATIONS,
  deriveKey,
  fromBase64,
  newKdfParams,
  openJson,
  sealJson,
  toBase64,
} from './crypto'
import { legacySnapshotFromBackup, migrateLegacy } from './migrations/legacy'
import { clearLegacySource, type LegacyEnv } from './migrations/legacySource'
import { upgradeRecord } from './migrations/recordMigrations'
import { RECORD_KINDS, RECORD_SCHEMAS, SCHEMA_VERSION, type RecordKind } from './schemas'
import type { KeepsakeStore, PhotoBytes, SaveItem } from './store'

const APP = 'keepsake'
const BACKUP_AAD = 'keepsake:backup:v1'
/** A file claiming more key-stretching than this is damaged or hostile. */
const MAX_FILE_KDF_ITERATIONS = 5_000_000

export type BackupFormat = 'encrypted' | 'plain' | 'legacy'

export type BackupErrorCode =
  | 'not-keepsake'
  | 'needs-passphrase'
  | 'wrong-passphrase'
  | 'damaged'
  | 'newer-version'

const BACKUP_ERROR_TEXT: Record<BackupErrorCode, string> = {
  'not-keepsake': 'That file is not a Keepsake backup.',
  'needs-passphrase': 'This backup is locked. Enter the passphrase it was saved with.',
  'wrong-passphrase': 'That passphrase did not open this backup.',
  damaged: 'This backup file is damaged and could not be read.',
  'newer-version': 'This backup was made by a newer version of Keepsake. Update the app first.',
}

export class BackupError extends Error {
  constructor(readonly code: BackupErrorCode) {
    super(BACKUP_ERROR_TEXT[code])
    this.name = 'BackupError'
  }
}

export interface BackupContents {
  format: BackupFormat
  exportedAt?: string
  items: SaveItem[]
  photos: PhotoBytes[]
  /** Plain-English lines about anything in the file that could not be read. */
  skipped: string[]
}

export interface RestoreReport {
  counts: Partial<Record<RecordKind, number>>
  photoCount: number
  skipped: string[]
}

export interface ExportOptions {
  /** Encrypted backups only. Off by default: a key is easy to re-enter. */
  includeApiKey?: boolean
  includePhotos?: boolean
  now?: Date
}

export interface EncryptedExportOptions extends ExportOptions {
  iterations?: number
}

/* ------------------------------- file shapes ------------------------------ */

const PayloadSchema = z.object({
  records: z.array(z.object({ kind: z.string(), value: z.unknown() })),
  photos: z.array(z.object({ id: z.string().min(1), data: z.string() })).default([]),
  /** Records that could not be read when the backup was made, so a gap is never silent. */
  unreadable: z.array(z.object({ key: z.string(), reason: z.string() })).default([]),
})
type Payload = z.output<typeof PayloadSchema>

const PlainFileSchema = PayloadSchema.extend({
  app: z.literal(APP),
  format: z.literal('plain-export'),
  v: z.number().int(),
  schemaVersion: z.number().int(),
  exportedAt: z.string().optional(),
})

const EncryptedFileSchema = z.object({
  app: z.literal(APP),
  format: z.literal('encrypted-backup'),
  v: z.number().int(),
  schemaVersion: z.number().int(),
  exportedAt: z.string().optional(),
  kdf: z.object({
    name: z.literal('PBKDF2'),
    hash: z.literal('SHA-256'),
    iterations: z.number().int().min(1).max(MAX_FILE_KDF_ITERATIONS),
    salt: z.string().min(1),
  }),
  box: z.object({ iv: z.string().min(1), ct: z.string().min(1) }),
})

/* --------------------------------- export --------------------------------- */

async function buildPayload(store: KeepsakeStore, options: ExportOptions): Promise<Payload> {
  const { items, photos } = await store.exportAll()
  const records = items.map(({ kind, value }) => {
    if (kind === 'settings' && !options.includeApiKey) {
      const { apiKey: _apiKey, ...rest } = value
      return { kind, value: rest as unknown }
    }
    return { kind, value: value as unknown }
  })
  return {
    records,
    photos:
      options.includePhotos === false
        ? []
        : photos.map((photo) => ({ id: photo.id, data: toBase64(photo.bytes) })),
    // Keys and error text only (never content): what this backup is missing.
    unreadable: store.problems.map((problem) => ({ key: problem.key, reason: problem.reason })),
  }
}

/**
 * How many records on this device could not be read and so are NOT in a
 * backup made now. Show this to the caretaker next to the backup button.
 */
export function unreadableCount(store: KeepsakeStore): number {
  return store.problems.length
}

/** A readable JSON file of everything except the API key. */
export async function exportPlain(store: KeepsakeStore, options: ExportOptions = {}): Promise<string> {
  const payload = await buildPayload(store, { ...options, includeApiKey: false })
  return JSON.stringify(
    {
      app: APP,
      format: 'plain-export',
      v: 1,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: (options.now ?? new Date()).toISOString(),
      ...payload,
    },
    null,
    2
  )
}

/** One file holding everything, locked with `passphrase`. */
export async function exportEncrypted(
  store: KeepsakeStore,
  passphrase: string,
  options: EncryptedExportOptions = {}
): Promise<string> {
  if (!passphrase) throw new Error('A passphrase is needed to lock the backup.')
  const payload = await buildPayload(store, options)
  const kdf = newKdfParams(options.iterations ?? KDF_ITERATIONS)
  const box = await sealJson(await deriveKey(passphrase, kdf), payload, BACKUP_AAD)
  return JSON.stringify({
    app: APP,
    format: 'encrypted-backup',
    v: 1,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: (options.now ?? new Date()).toISOString(),
    kdf: { name: kdf.name, hash: kdf.hash, iterations: kdf.iterations, salt: toBase64(kdf.salt) },
    box: { iv: toBase64(box.iv), ct: toBase64(box.ct) },
  })
}

export function backupFileName(format: 'encrypted' | 'plain', now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10)
  return format === 'encrypted' ? `keepsake-backup-${day}.keepsake` : `keepsake-export-${day}.json`
}

/* ---------------------------------- read ---------------------------------- */

function parseFile(fileText: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(fileText)
  } catch {
    throw new BackupError('not-keepsake')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BackupError('not-keepsake')
  }
  const file = parsed as Record<string, unknown>
  if (file.app !== APP) throw new BackupError('not-keepsake')
  return file
}

/** What kind of backup is this? Lets the screen ask for a passphrase first. */
export function inspectBackup(fileText: string): { format: BackupFormat; exportedAt?: string } {
  const file = parseFile(fileText)
  const exportedAt = typeof file.exportedAt === 'string' ? file.exportedAt : undefined
  if (file.format === 'encrypted-backup') return { format: 'encrypted', exportedAt }
  if (file.format === 'plain-export') return { format: 'plain', exportedAt }
  if (file.format === undefined && Array.isArray(file.profiles)) return { format: 'legacy', exportedAt }
  throw new BackupError('not-keepsake')
}

function fromPayload(payload: Payload): Pick<BackupContents, 'items' | 'photos' | 'skipped'> {
  const items: SaveItem[] = []
  const skipped: string[] = []
  if (payload.unreadable.length) {
    const count = payload.unreadable.length
    skipped.push(
      `${count} record${count === 1 ? '' : 's'} could not be read on the device when this backup was made, so ${count === 1 ? 'it is' : 'they are'} not in it.`
    )
  }
  for (const record of payload.records) {
    if (!RECORD_KINDS.includes(record.kind as RecordKind)) {
      skipped.push(`A record of an unknown kind ("${record.kind}") was left out.`)
      continue
    }
    const kind = record.kind as RecordKind
    try {
      const value = RECORD_SCHEMAS[kind].parse(upgradeRecord(kind, record.value))
      items.push({ kind, value } as SaveItem)
    } catch (error) {
      const why = error instanceof z.ZodError ? error.issues[0]?.message : (error as Error).message
      skipped.push(`A ${kind} record could not be read (${why ?? 'unknown problem'}).`)
    }
  }
  const photos: PhotoBytes[] = []
  for (const photo of payload.photos) {
    try {
      photos.push({ id: photo.id, bytes: fromBase64(photo.data) })
    } catch {
      skipped.push('A photo in the file was damaged and was left out.')
    }
  }
  return { items, photos, skipped }
}

/**
 * Open a backup file and check every record in it. Nothing is saved yet;
 * pass the result to `restoreBackup`. Throws `BackupError` with a calm,
 * plain-English message for the caretaker.
 */
export async function readBackup(fileText: string, passphrase?: string): Promise<BackupContents> {
  const file = parseFile(fileText)
  const { format, exportedAt } = inspectBackup(fileText)

  if (format === 'legacy') {
    const snapshot = legacySnapshotFromBackup(file)
    if (!snapshot) throw new BackupError('damaged')
    const { items, report } = migrateLegacy(snapshot)
    return { format, exportedAt, items, photos: [], skipped: report.skipped }
  }

  if (typeof file.schemaVersion === 'number' && file.schemaVersion > SCHEMA_VERSION) {
    throw new BackupError('newer-version')
  }

  if (format === 'plain') {
    const plain = PlainFileSchema.safeParse(file)
    if (!plain.success) throw new BackupError('damaged')
    return { format, exportedAt, ...fromPayload(plain.data) }
  }

  const sealed = EncryptedFileSchema.safeParse(file)
  if (!sealed.success) throw new BackupError('damaged')
  if (!passphrase) throw new BackupError('needs-passphrase')
  let salt, iv, ct
  try {
    salt = fromBase64(sealed.data.kdf.salt)
    iv = fromBase64(sealed.data.box.iv)
    ct = fromBase64(sealed.data.box.ct)
  } catch {
    throw new BackupError('damaged')
  }
  const key = await deriveKey(passphrase, { ...sealed.data.kdf, salt })
  let opened: unknown
  try {
    opened = await openJson(key, { v: 1, iv, ct }, BACKUP_AAD)
  } catch {
    // AES-GCM cannot tell a wrong passphrase from an altered file.
    throw new BackupError('wrong-passphrase')
  }
  const payload = PayloadSchema.safeParse(opened)
  if (!payload.success) throw new BackupError('damaged')
  return { format, exportedAt, ...fromPayload(payload.data) }
}

/* --------------------------------- restore -------------------------------- */

/**
 * Save a backup's contents to this device.
 *
 *  - `merge` (default): adds to what is here. A record in the backup replaces
 *    the same record on the device; everything else is kept.
 *  - `replace`: the device ends up holding exactly what is in the backup.
 *
 * Either way it is one all-or-nothing write, the PIN is unchanged, and the
 * API key already on this device is kept unless the backup carries its own.
 */
export async function restoreBackup(
  store: KeepsakeStore,
  contents: BackupContents,
  options: { mode?: 'merge' | 'replace' } = {}
): Promise<RestoreReport> {
  const skipped = [...contents.skipped]
  const withBytes = new Set(contents.photos.map((photo) => photo.id))

  const items: SaveItem[] = []
  let photosWithoutPixels = 0
  for (const item of contents.items) {
    if (item.kind === 'settings') continue
    if (item.kind === 'photo' && !withBytes.has(item.value.id)) {
      // Only keep a photo record when its picture is already on this device.
      if (!(await store.getPhotoBytes(item.value.id))) {
        photosWithoutPixels += 1
        continue
      }
    }
    items.push(item)
  }
  if (photosWithoutPixels) {
    skipped.push(
      `${photosWithoutPixels} photo${photosWithoutPixels === 1 ? ' was' : 's were'} not inside this backup file.`
    )
  }

  const current = await store.getSettings()
  const incoming = contents.items.find((item) => item.kind === 'settings')?.value
  const profileIds = new Set(
    items.flatMap((item) => (item.kind === 'profile' ? [item.value.id] : []))
  )
  if (options.mode !== 'replace') {
    for (const profile of await store.list('profile')) profileIds.add(profile.id)
  }
  const settings = { ...current, ...incoming, apiKey: incoming?.apiKey ?? current.apiKey }
  if (!settings.activeProfileId || !profileIds.has(settings.activeProfileId)) {
    settings.activeProfileId = [...profileIds][0]
  }
  items.push({ kind: 'settings', value: settings })

  const knownIds = new Set(items.flatMap((item) => (item.kind === 'photo' ? [item.value.id] : [])))
  const photos = contents.photos.filter((photo) => knownIds.has(photo.id))
  await store.importAll(items, photos, { replace: options.mode === 'replace' })

  const counts: RestoreReport['counts'] = {}
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1
  return { counts, photoCount: photos.length, skipped }
}

/* ----------------------------- delete everything -------------------------- */

/** What the caretaker must type, so this can never happen by a stray tap. */
export const DELETE_CONFIRMATION = 'delete everything'

export function isDeleteConfirmation(typed: string): boolean {
  return typed.trim().toLowerCase() === DELETE_CONFIRMATION
}

export class NotConfirmedError extends Error {
  constructor() {
    super(`To delete everything, type "${DELETE_CONFIRMATION}".`)
    this.name = 'NotConfirmedError'
  }
}

/**
 * Erase every profile, visit, photo, setting, the API key, and the PIN from
 * this device, including anything the old version of the app left behind.
 * Works while locked. Backup files already downloaded are not touched.
 */
export async function deleteEverything(
  store: KeepsakeStore,
  typedConfirmation: string,
  env?: LegacyEnv
): Promise<void> {
  if (!isDeleteConfirmation(typedConfirmation)) throw new NotConfirmedError()
  await store.wipe()
  await clearLegacySource(env)
}
