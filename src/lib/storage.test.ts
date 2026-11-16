import { describe, expect, it } from 'vitest'
import type { Profile } from '../types'
import { emptyFavorites } from '../types'
import {
  buildBackup,
  ensureSchema,
  loadProfiles,
  loadSettings,
  restoreBackup,
  saveProfile,
  saveSettings,
} from './storage'

/** Clearly fictional sample person. Never use real family details in tests. */
function walt(): Profile {
  return {
    id: 'walt-1',
    name: 'Walt Sample',
    preferredName: 'Walt',
    birthYear: 1942,
    hometown: 'Macon, Georgia',
    family: [{ id: 'p1', name: 'June', relationship: 'Daughter' }],
    favoriteMusic: [],
    favorites: emptyFavorites(),
    topicsToAvoid: ['the accident'],
    factsToReinforce: ['Lunch is at noon'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('storage (existing v2 localStorage layer)', () => {
  it('saves and loads a profile', () => {
    ensureSchema()
    saveProfile(walt())
    const [loaded] = loadProfiles()
    expect(loaded.preferredName).toBe('Walt')
    expect(loaded.topicsToAvoid).toEqual(['the accident'])
  })

  it('returns safe defaults when stored JSON is corrupted', () => {
    localStorage.setItem('keepsake:profiles', '{not json')
    expect(loadProfiles()).toEqual([])
  })

  it('never puts the API key or PIN hash into a backup', () => {
    saveProfile(walt())
    saveSettings({ ...loadSettings(), apiKey: 'sk-ant-test-not-real', pinHash: 'abc' })
    const backup = JSON.stringify(buildBackup())
    expect(backup).not.toContain('sk-ant-test-not-real')
    expect(backup).not.toContain('pinHash')
  })

  it('restores a backup it made itself', () => {
    saveProfile(walt())
    const backup = JSON.stringify(buildBackup())
    localStorage.clear()
    const result = restoreBackup(backup)
    expect(result.ok).toBe(true)
    expect(loadProfiles()[0].preferredName).toBe('Walt')
  })

  it('refuses a file that is not a Keepsake backup and changes nothing', () => {
    saveProfile(walt())
    expect(restoreBackup('hello').ok).toBe(false)
    expect(restoreBackup('{"app":"other","profiles":[]}').ok).toBe(false)
    expect(loadProfiles()).toHaveLength(1)
  })
})
