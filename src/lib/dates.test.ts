import { describe, expect, it } from 'vitest'
import { isDayBefore, isoDay } from './dates'

describe('isoDay', () => {
  it('formats a local date as yyyy-mm-dd with zero padding', () => {
    expect(isoDay(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(isoDay(new Date(2026, 11, 31))).toBe('2026-12-31')
  })
})

describe('isDayBefore', () => {
  it('is true for consecutive days', () => {
    expect(isDayBefore('2026-05-10', '2026-05-11')).toBe(true)
  })

  it('is false for the same day', () => {
    expect(isDayBefore('2026-05-10', '2026-05-10')).toBe(false)
  })

  it('is false for days two apart', () => {
    expect(isDayBefore('2026-05-10', '2026-05-12')).toBe(false)
  })

  it('is false in reversed order', () => {
    expect(isDayBefore('2026-05-11', '2026-05-10')).toBe(false)
  })

  it('is true across a month end and a year end', () => {
    expect(isDayBefore('2026-01-31', '2026-02-01')).toBe(true)
    expect(isDayBefore('2026-12-31', '2027-01-01')).toBe(true)
  })

  it('is true across both US daylight-saving changes', () => {
    expect(isDayBefore('2026-03-07', '2026-03-08')).toBe(true)
    expect(isDayBefore('2026-03-08', '2026-03-09')).toBe(true)
    expect(isDayBefore('2026-10-31', '2026-11-01')).toBe(true)
    expect(isDayBefore('2026-11-01', '2026-11-02')).toBe(true)
  })

  it('handles a leap day', () => {
    expect(isDayBefore('2028-02-28', '2028-02-29')).toBe(true)
    expect(isDayBefore('2028-02-29', '2028-03-01')).toBe(true)
  })

  it('is false for garbage input', () => {
    expect(isDayBefore('', '')).toBe(false)
    expect(isDayBefore('', '2026-05-11')).toBe(false)
    expect(isDayBefore('2026-05-10', 'not-a-date')).toBe(false)
    expect(isDayBefore('not-a-date', 'not-a-date')).toBe(false)
  })
})
