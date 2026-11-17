/**
 * The migration runner for stored records.
 *
 * When a future release changes a record's shape, bump `SCHEMA_VERSION` in
 * `schemas.ts` and add a step here that turns version N into version N+1.
 * On read, each record is walked forward one step at a time until it is
 * current, then checked against its zod schema.
 *
 * Example for a future version 4:
 *
 *   visit: { 3: (raw) => ({ ...raw, newField: [] }) }
 *
 * Steps must be pure and must never throw away user data: move anything
 * that no longer fits into the record's `legacy` bag instead.
 */
import { SCHEMA_VERSION, type RecordKind } from '../schemas'

export type MigrationStep = (raw: Record<string, unknown>) => Record<string, unknown>
export type MigrationSteps = Partial<Record<RecordKind, Record<number, MigrationStep>>>

/** No steps yet: version 3 is the first IndexedDB shape. */
export const RECORD_MIGRATIONS: MigrationSteps = {}

export class NewerDataError extends Error {
  constructor(kind: string, found: number) {
    super(
      `This ${kind} was saved by a newer version of Keepsake (data version ${found}). ` +
        'Update the app to read it.'
    )
    this.name = 'NewerDataError'
  }
}

export function upgradeRecord(
  kind: RecordKind,
  raw: unknown,
  steps: MigrationSteps = RECORD_MIGRATIONS,
  target: number = SCHEMA_VERSION
): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  let current = raw as Record<string, unknown>
  let from = typeof current.schemaVersion === 'number' ? current.schemaVersion : target
  if (from > target) throw new NewerDataError(kind, from)

  while (from < target) {
    const step = steps[kind]?.[from]
    // A version with no step for this kind means "nothing changed for it".
    if (step) current = step(current)
    from += 1
    current = { ...current, schemaVersion: from }
  }
  return current
}
