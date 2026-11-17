// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { StorageAdapter, StoredRecord } from './adapter'
import { IdbStorageAdapter } from './idbAdapter'
import { MemoryStorageAdapter } from './memoryAdapter'

// setup.ts clears browser storage after every test; the node environment has none.
beforeAll(() => {
  if (typeof localStorage === 'undefined') {
    const stub = { clear: () => undefined }
    vi.stubGlobal('localStorage', stub)
    vi.stubGlobal('sessionStorage', stub)
  }
})

function rec(kind: string, id: string, profileId?: string, extra: Partial<StoredRecord> = {}) {
  const record: StoredRecord = {
    key: `${kind}:${id}`,
    kind,
    id,
    updatedAt: '2025-01-01T00:00:00.000Z',
    schemaVersion: 3,
    plain: { id, name: 'Walt' },
    ...extra,
  }
  if (profileId !== undefined) record.profileId = profileId
  return record
}

const sortKeys = (records: StoredRecord[]): string[] => records.map((r) => r.key).sort()

interface Harness {
  adapter: StorageAdapter
  cleanup: () => Promise<void>
}

const factories: [string, () => Harness][] = [
  [
    'MemoryStorageAdapter',
    () => ({ adapter: new MemoryStorageAdapter(), cleanup: async () => undefined }),
  ],
  [
    'IdbStorageAdapter',
    () => {
      const idb = new IdbStorageAdapter(`keepsake-test-${crypto.randomUUID()}`)
      return { adapter: idb, cleanup: () => idb.close() }
    },
  ],
]

describe.each(factories)('%s contract', (_name, make) => {
  const cleanups: (() => Promise<void>)[] = []
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) await fn()
  })
  function fresh(): StorageAdapter {
    const { adapter, cleanup } = make()
    cleanups.push(cleanup)
    return adapter
  }

  it('puts and gets a record, and returns undefined for a missing one', async () => {
    const a = fresh()
    await a.write({ put: [rec('profile', 'walt', 'walt')] })
    expect(await a.get('profile', 'walt')).toEqual(rec('profile', 'walt', 'walt'))
    expect(await a.get('profile', 'nobody')).toBeUndefined()
  })

  it('lists nothing from an empty adapter', async () => {
    const a = fresh()
    expect(await a.list('visit')).toEqual([])
    expect(await a.listAll()).toEqual([])
  })

  it('filters list by kind and by profile', async () => {
    const a = fresh()
    await a.write({
      put: [
        rec('visit', 'v1', 'walt'),
        rec('visit', 'v2', 'walt'),
        rec('visit', 'v3', 'june'),
        rec('note', 'n1', 'walt'),
      ],
    })
    expect(sortKeys(await a.list('visit'))).toEqual(['visit:v1', 'visit:v2', 'visit:v3'])
    expect(sortKeys(await a.list('visit', 'walt'))).toEqual(['visit:v1', 'visit:v2'])
    expect(await a.list('visit', 'nobody')).toEqual([])
    expect(sortKeys(await a.list('note'))).toEqual(['note:n1'])
  })

  it('lists everything with listAll', async () => {
    const a = fresh()
    await a.write({ put: [rec('profile', 'walt', 'walt'), rec('settings', 'app')] })
    expect(sortKeys(await a.listAll())).toEqual(['profile:walt', 'settings:app'])
  })

  it('deletes records and ignores keys that do not exist', async () => {
    const a = fresh()
    await a.write({ put: [rec('note', 'n1', 'walt'), rec('note', 'n2', 'walt')] })
    await a.write({ delete: ['note:n1', 'note:missing'] })
    expect(await a.get('note', 'n1')).toBeUndefined()
    expect(await a.get('note', 'n2')).toBeDefined()
  })

  it('sets, gets and deletes meta', async () => {
    const a = fresh()
    expect(await a.getMeta('vault')).toBeUndefined()
    await a.write({ setMeta: { vault: { v: 1 }, other: 'x' } })
    expect(await a.getMeta('vault')).toEqual({ v: 1 })
    await a.write({ deleteMeta: ['vault'] })
    expect(await a.getMeta('vault')).toBeUndefined()
    expect(await a.getMeta('other')).toBe('x')
  })

  it('applies put, delete and setMeta together in one batch', async () => {
    const a = fresh()
    await a.write({ put: [rec('note', 'old', 'walt')] })
    await a.write({
      put: [rec('note', 'new', 'walt')],
      delete: ['note:old'],
      setMeta: { migrated: true },
    })
    expect(await a.get('note', 'old')).toBeUndefined()
    expect(await a.get('note', 'new')).toBeDefined()
    expect(await a.getMeta('migrated')).toBe(true)
  })

  it('clear empties records and meta', async () => {
    const a = fresh()
    await a.write({ put: [rec('note', 'n1', 'walt')], setMeta: { vault: 1 } })
    await a.clear()
    expect(await a.listAll()).toEqual([])
    expect(await a.getMeta('vault')).toBeUndefined()
  })

  it('keeps Uint8Array values intact', async () => {
    const a = fresh()
    const bytes = new Uint8Array([0, 1, 2, 254, 255])
    const iv = new Uint8Array(12).fill(7)
    await a.write({
      put: [
        rec('photo', 'p1', 'walt', {
          bytes,
          sealedBytes: { v: 1, iv, ct: new Uint8Array([9, 8, 7]) },
        }),
      ],
    })
    const back = await a.get('photo', 'p1')
    expect(back?.bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(back?.bytes ?? [])).toEqual([0, 1, 2, 254, 255])
    expect(Array.from(back?.sealedBytes?.iv ?? [])).toEqual(Array.from(iv))
    expect(Array.from(back?.sealedBytes?.ct ?? [])).toEqual([9, 8, 7])
  })

  it('returns copies, so mutating a result does not change what is stored', async () => {
    const a = fresh()
    await a.write({ put: [rec('profile', 'walt', 'walt', { bytes: new Uint8Array([1, 2, 3]) })] })
    const first = await a.get('profile', 'walt')
    first!.plain = { id: 'walt', name: 'Changed' }
    first!.bytes![0] = 99
    const listed = await a.list('profile')
    listed[0]!.updatedAt = 'changed'
    const all = await a.listAll()
    all[0]!.id = 'changed'

    const again = await a.get('profile', 'walt')
    expect(again?.plain).toEqual({ id: 'walt', name: 'Walt' })
    expect(again?.bytes?.[0]).toBe(1)
    expect(again?.updatedAt).toBe('2025-01-01T00:00:00.000Z')
    expect(again?.id).toBe('walt')
  })

  it('does not change what was stored when the caller mutates its input afterwards', async () => {
    const a = fresh()
    const input = rec('profile', 'walt', 'walt')
    await a.write({ put: [input] })
    input.updatedAt = 'mutated'
    expect((await a.get('profile', 'walt'))?.updatedAt).toBe('2025-01-01T00:00:00.000Z')
  })
})

describe('IdbStorageAdapter persistence', () => {
  it('keeps data across a second instance with the same name', async () => {
    const name = `keepsake-test-${crypto.randomUUID()}`
    const first = new IdbStorageAdapter(name)
    await first.write({ put: [rec('profile', 'walt', 'walt')], setMeta: { vault: { v: 1 } } })
    await first.close()

    const second = new IdbStorageAdapter(name)
    try {
      expect(await second.get('profile', 'walt')).toEqual(rec('profile', 'walt', 'walt'))
      expect(await second.getMeta('vault')).toEqual({ v: 1 })
    } finally {
      await second.close()
    }
  })

  it('keeps different database names separate', async () => {
    const a = new IdbStorageAdapter(`keepsake-test-${crypto.randomUUID()}`)
    const b = new IdbStorageAdapter(`keepsake-test-${crypto.randomUUID()}`)
    try {
      await a.write({ put: [rec('profile', 'walt', 'walt')] })
      expect(await b.listAll()).toEqual([])
    } finally {
      await a.close()
      await b.close()
    }
  })

  it('close is safe to call before anything was opened', async () => {
    await expect(new IdbStorageAdapter(`keepsake-test-${crypto.randomUUID()}`).close()).resolves
      .toBeUndefined()
  })
})
