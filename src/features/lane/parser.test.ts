import { describe, expect, it } from 'vitest'
import { parseLaneReply, parseSummary } from './parser'

describe('parseLaneReply (existing v2 behavior)', () => {
  it('reads a plain JSON reply', () => {
    const reply = parseLaneReply(
      '{"message": "That porch sounds lovely.", "suggestions": ["It was", "I\'m not sure"]}'
    )
    expect(reply?.message).toBe('That porch sounds lovely.')
    expect(reply?.suggestions).toContain('It was')
  })

  it('reads JSON wrapped in a code fence with chatter around it', () => {
    const reply = parseLaneReply(
      'Sure!\n```json\n{"message": "Hello there.", "suggestions": ["Hello"]}\n```'
    )
    expect(reply?.message).toBe('Hello there.')
  })

  it('never offers more than three chips and always keeps an easy way out', () => {
    const reply = parseLaneReply(
      '{"message": "Tea or coffee?", "suggestions": ["Tea", "Coffee", "Both", "Neither", "Water"]}'
    )
    expect(reply).not.toBeNull()
    expect(reply!.suggestions.length).toBeLessThanOrEqual(3)
    expect(reply!.suggestions.some((chip) => /not sure|tell me more/i.test(chip))).toBe(true)
  })

  it('returns null for text that is not JSON, so the caller can fall back', () => {
    expect(parseLaneReply('I am just chatting, no JSON here.')).toBeNull()
    expect(parseLaneReply('{"message": ""}')).toBeNull()
    expect(parseLaneReply('')).toBeNull()
  })
})

describe('parseSummary (existing v2 behavior)', () => {
  it('keeps engagement inside 1 to 5', () => {
    const high = parseSummary('{"summary": "A warm visit.", "engagement": 99}')
    const low = parseSummary('{"summary": "A quiet visit.", "engagement": -4}')
    expect(high?.engagement).toBe(5)
    expect(low?.engagement).toBe(1)
  })

  it('returns null when the summary text is missing', () => {
    expect(parseSummary('{"engagement": 3}')).toBeNull()
  })
})
