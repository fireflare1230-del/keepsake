/**
 * The data layer's front door. Screens and the Lane engine import from
 * `src/data` (this file) and nowhere deeper.
 *
 * Typical start-up, once the new screens use this layer (Phases 4-5):
 *
 *   const { store, persistent } = await openKeepsakeStore()
 *   const outcome = await runLegacyMigration(store)   // safe on every start
 *   if (store.status() === 'locked') -> ask for the PIN, then store.unlock(pin)
 *   if (await legacyPinPending(store)) -> ask for the old PIN, claimLegacyPin()
 *   if (!persistent) -> tell the caretaker nothing will be saved in this browser
 */
import { IdbStorageAdapter } from './storage/idbAdapter'
import { MemoryStorageAdapter } from './storage/memoryAdapter'
import { KeepsakeStore } from './store'

export * from './schemas'
export * from './store'
export * from './backup'
export {
  KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  CryptoUnavailableError,
  WrongPassphraseError,
  passphraseStrength,
} from './crypto'
export {
  claimLegacyPin,
  finishLegacyMigration,
  legacyPinPending,
  runLegacyMigration,
  type LegacyMigrationOutcome,
  type LegacyMigrationRecord,
} from './migrations/legacyRunner'
export { hasLegacySource } from './migrations/legacySource'
export { legacyProfileForLane } from './migrations/legacy'
export type { MigrationReport } from './migrations/legacy'
export type { StorageAdapter } from './storage/adapter'
export { MemoryStorageAdapter } from './storage/memoryAdapter'

export interface OpenedStore {
  store: KeepsakeStore
  /**
   * False when the browser refused IndexedDB (some private-browsing modes).
   * The app still runs, but nothing survives closing the tab, and the
   * caretaker must be told so plainly before they type a life story.
   */
  persistent: boolean
}

/** Open this device's Keepsake data. Never throws for a blocked database. */
export async function openKeepsakeStore(name?: string): Promise<OpenedStore> {
  try {
    const adapter = new IdbStorageAdapter(name)
    const store = await KeepsakeStore.open(adapter)
    return { store, persistent: true }
  } catch {
    const adapter = new MemoryStorageAdapter({ persistent: false })
    return { store: await KeepsakeStore.open(adapter), persistent: false }
  }
}

/**
 * Ask the browser not to clear Keepsake's data when the device runs low on
 * space. Best effort: returns false when the browser says no or cannot say.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}
