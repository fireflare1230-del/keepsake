// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_VERSION } from '../schemas'
import { NewerDataError, upgradeRecord, type MigrationSteps } from './recordMigrations'

// src/test/setup.ts clears these after each test; the node environment has none.
vi.stubGlobal('localStorage', { clear: () => undefined })
vi.stubGlobal('sessionStorage', { clear: () => undefined })

describe('upgradeRecord', () => {
  it('returns non-objects unchanged', () => {
    expect(upgradeRecord('visit', null)).toBeNull()
    expect(upgradeRecord('visit', undefined)).toBeUndefined()
    expect(upgradeRecord('visit', 'text')).toBe('text')
    expect(upgradeRecord('visit', 7)).toBe(7)
    const arr = [1, 2]
    expect(upgradeRecord('visit', arr)).toBe(arr)
  })

  it('returns a record at the current version unchanged', () => {
    const record = { id: 'v1', schemaVersion: SCHEMA_VERSION }
    expect(upgradeRecord('visit', record)).toEqual(record)
  })

  it('treats a record with no schemaVersion as current', () => {
    const steps: MigrationSteps = { visit: { 3: (r) => ({ ...r, ran: true }) } }
    expect(upgradeRecord('visit', { id: 'v1' }, steps, 4)).toEqual({ id: 'v1' })
  })

  it('runs each step once, in order, and ends at the target', () => {
    const calls: number[] = []
    const steps: MigrationSteps = {
      visit: {
        3: (r) => {
          calls.push(3)
          return { ...r, trail: [...(r.trail as string[]), 'three'] }
        },
        4: (r) => {
          calls.push(4)
          return { ...r, trail: [...(r.trail as string[]), 'four'] }
        },
      },
    }
    const out = upgradeRecord('visit', { id: 'v1', schemaVersion: 3, trail: [] }, steps, 5)
    expect(calls).toEqual([3, 4])
    expect(out).toEqual({ id: 'v1', schemaVersion: 5, trail: ['three', 'four'] })
  })

  it('only bumps the version for a kind with no step', () => {
    const steps: MigrationSteps = { visit: { 3: (r) => ({ ...r, changed: true }) } }
    expect(upgradeRecord('profile', { id: 'p1', schemaVersion: 3 }, steps, 5)).toEqual({
      id: 'p1',
      schemaVersion: 5,
    })
  })

  it('throws NewerDataError for a record from a newer version', () => {
    expect.assertions(3)
    try {
      upgradeRecord('visit', { id: 'v1', schemaVersion: SCHEMA_VERSION + 1 })
    } catch (error) {
      expect(error).toBeInstanceOf(NewerDataError)
      expect((error as Error).name).toBe('NewerDataError')
      expect((error as Error).message).toMatch(/newer version/)
    }
  })

  it('does not change the input object', () => {
    const input = { id: 'v1', schemaVersion: 3, items: ['a'] }
    const copy = JSON.parse(JSON.stringify(input)) as typeof input
    const steps: MigrationSteps = { visit: { 3: (r) => ({ ...r, extra: 1 }) } }
    const out = upgradeRecord('visit', input, steps, 4)
    expect(input).toEqual(copy)
    expect(out).not.toBe(input)
  })
})
