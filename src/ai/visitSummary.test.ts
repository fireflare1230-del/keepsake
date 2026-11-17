// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { VisitSummarySchema } from '../data/schemas'
import { parseAiVisitSummary, toStoredSummary } from './visitSummary'

function validSummary(): Record<string, unknown> {
  return {
    overview: 'Walt enjoyed talking about his years on the road.',
    highlights: ['He laughed about his first truck.', 'He named his old route.'],
    moodArc: 'Calm at first, then lively.',
    topicsThatSparkedJoy: ['the first truck'],
    topicsToRevisit: ['the old route'],
    distressNotes: [],
    srtProgress: 'He found the answer with a small cue.',
    engagement: 4,
    suggestedNextPrompt: 'Ask about the coffee he liked on the road.',
  }
}

describe('parseAiVisitSummary', () => {
  it('accepts a full valid summary', () => {
    expect(parseAiVisitSummary(validSummary())).toEqual(validSummary())
  })

  it('cuts five highlights to three', () => {
    const result = parseAiVisitSummary({
      ...validSummary(),
      highlights: ['a', 'b', 'c', 'd', 'e'],
    })
    expect(result.highlights).toEqual(['a', 'b', 'c'])
  })

  it('drops blank list items', () => {
    const result = parseAiVisitSummary({
      ...validSummary(),
      topicsToRevisit: ['  ', 'the route', ''],
    })
    expect(result.topicsToRevisit).toEqual(['the route'])
  })

  it('accepts empty lists', () => {
    const result = parseAiVisitSummary({ ...validSummary(), highlights: [] })
    expect(result.highlights).toEqual([])
  })

  it.each([0, 6, 2.5])('rejects engagement %s', (engagement) => {
    expect(() => parseAiVisitSummary({ ...validSummary(), engagement })).toThrow()
  })

  it('rejects a missing overview', () => {
    const raw = validSummary()
    delete raw.overview
    expect(() => parseAiVisitSummary(raw)).toThrow()
  })

  it('rejects non-objects', () => {
    expect(() => parseAiVisitSummary(null)).toThrow()
  })

  it('accepts null srtProgress and suggestedNextPrompt', () => {
    const result = parseAiVisitSummary({
      ...validSummary(),
      srtProgress: null,
      suggestedNextPrompt: null,
    })
    expect(result.srtProgress).toBeNull()
    expect(result.suggestedNextPrompt).toBeNull()
  })
})

describe('toStoredSummary', () => {
  it('marks the summary as AI-written with no notes', () => {
    const stored = toStoredSummary(parseAiVisitSummary(validSummary()))
    expect(stored.generatedBy).toBe('ai')
    expect(stored.notes).toEqual([])
    expect(stored.overview).toBe(validSummary().overview)
  })

  it('maps null optional fields to undefined', () => {
    const stored = toStoredSummary(
      parseAiVisitSummary({ ...validSummary(), srtProgress: null, suggestedNextPrompt: null })
    )
    expect(stored.srtProgress).toBeUndefined()
    expect(stored.suggestedNextPrompt).toBeUndefined()
  })

  it('passes the data layer schema', () => {
    const full = toStoredSummary(parseAiVisitSummary(validSummary()))
    expect(() => VisitSummarySchema.parse(full)).not.toThrow()
    const sparse = toStoredSummary(
      parseAiVisitSummary({ ...validSummary(), srtProgress: null, suggestedNextPrompt: null })
    )
    expect(() => VisitSummarySchema.parse(sparse)).not.toThrow()
  })
})
