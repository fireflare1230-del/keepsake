import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { legacyProfileForLane } from '../data'
import { loadVisits, saveSettings } from '../lib/storage'
import { DEFAULT_MODEL, type Profile } from '../types'
import LaneVisit from './LaneVisit'
import { MOOD_TO_SCALE, themeFor, toOldSummary } from './bridge'

const walt: Profile = {
  id: 'walt',
  name: 'Walter',
  preferredName: 'Walt',
  birthYear: 1942,
  hometown: 'Dalton',
  family: [{ id: 'p1', name: 'Jamie', relationship: 'Grandson' }],
  favoriteMusic: [],
  favorites: { sports: [], drinks: [], foods: [], shows: [], hobbies: ['fishing'] },
  topicsToAvoid: [],
  factsToReinforce: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

function renderVisit(preview = false) {
  const profile = legacyProfileForLane(walt, '2026-12-01T12:00:00.000Z')
  if (!profile) throw new Error('profile did not convert')
  return render(
    <MemoryRouter>
      <LaneVisit profile={profile} preview={preview} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  localStorage.clear()
  saveSettings({
    apiKey: 'sk-test',
    model: DEFAULT_MODEL,
    readAloudEnabled: false,
    caretakerName: 'Sam',
    caretakerPhone: '555 123 4567',
  })
  // Never call the real API: every request fails, so Lane uses its calm scripted lines.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new TypeError('offline')))
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LaneVisit', () => {
  it('greets by name, says Lane is an AI, and offers mood cards', () => {
    renderVisit()
    expect(screen.getByText(/Walt\. I'm Lane, your AI companion/)).toBeInTheDocument()
    const moods = screen.getByRole('group', { name: /how are you feeling/i })
    expect(moods).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /worried/i })).toBeInTheDocument()
  })

  it('keeps the stop and help buttons on screen, and help shows a call button', async () => {
    renderVisit()
    expect(screen.getByRole('button', { name: "I'd like to stop" })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Get Sam' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Call Sam' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^tel:/)
    )
    await userEvent.click(screen.getByRole('button', { name: /back to our visit/i }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('moves on after a mood and never shows the person an error', async () => {
    renderVisit()
    await userEvent.click(screen.getByRole('button', { name: /calm/i }))
    await waitFor(() => expect(screen.queryByText('Lane is thinking')).not.toBeInTheDocument())
    const text = document.body.textContent?.toLowerCase() ?? ''
    for (const word of ['error', 'api', 'network', 'failed']) expect(text).not.toContain(word)
  })

  it('ends warmly on "I\'d like to stop" and saves the visit', async () => {
    renderVisit()
    await userEvent.click(screen.getByRole('button', { name: "I'd like to stop" }))
    expect(await screen.findByText(/thank you for spending time with me/i)).toBeInTheDocument()
    await waitFor(() => expect(loadVisits('walt')).toHaveLength(1))
  })

  it('saves nothing in caretaker preview', async () => {
    renderVisit(true)
    await userEvent.click(screen.getByRole('button', { name: "I'd like to stop" }))
    await screen.findByText(/thank you for spending time with me/i)
    expect(loadVisits('walt')).toHaveLength(0)
  })
})

describe('bridge', () => {
  it('maps moods onto the old 1-5 scale, gentlest lowest', () => {
    expect(MOOD_TO_SCALE.happy).toBe(5)
    expect(MOOD_TO_SCALE.worried).toBe(1)
  })

  it('names a visit after its first topic, or a gentle default', () => {
    expect(themeFor(['fishing trips'])).toBe('Fishing trips')
    expect(themeFor([])).toBe('A visit with Lane')
  })

  it('carries distress notes into the old summary flags', () => {
    const old = toOldSummary({
      highlights: ['Talked about fishing'],
      topicsThatSparkedJoy: [],
      topicsToRevisit: [],
      distressNotes: ['Asked for Sam once'],
      notes: [],
      engagement: 4,
      generatedBy: 'scripted',
    })
    expect(old.flags).toEqual(['Asked for Sam once'])
    expect(old.summary).toBe('Talked about fishing')
  })
})
