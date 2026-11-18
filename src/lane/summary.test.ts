// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { AiError } from '../ai'
import { VisitSummarySchema } from '../data/schemas'
import {
  CARETAKER,
  createFakeProvider,
  makeClock,
  makeIdCounter,
  makeTarget,
  makeWalt,
} from './fixtures/fakeProvider'
import { LaneSession, type VisitResult } from './session'
import {
  buildSummaryInstructions,
  buildVisitText,
  scriptedSummary,
  summarizeVisit,
  type SummaryInput,
} from './summary'

/** A real visit: practice (right answer), a spoken line with markup, then a mild upset. */
async function busyVisit(): Promise<SummaryInput> {
  const fake = createFakeProvider()
  const clock = makeClock()
  const target = makeTarget()
  const session = new LaneSession({
    provider: fake.provider,
    profile: makeWalt(),
    visitId: 'v1',
    caretakerName: CARETAKER.name,
    srtTarget: target,
    now: clock.now,
    newId: makeIdCounter(),
  })
  session.start()
  await session.chooseMood('happy')
  for (const text of ['Sure', 'Okay', 'Jamie', 'I drove a <b>big</b> truck', 'I want to go home']) {
    clock.advance(30_000)
    await session.reply(text)
  }
  return { result: session.result(), profile: { preferredName: 'Walt' }, srtTarget: target }
}

async function quietVisit(): Promise<SummaryInput> {
  const session = new LaneSession({
    provider: createFakeProvider().provider,
    profile: makeWalt(),
    visitId: 'v2',
    newId: makeIdCounter(),
  })
  session.start()
  return { result: session.result(), profile: { preferredName: 'Walt' } }
}

describe('buildSummaryInstructions', () => {
  it('forbids grading and medical advice', () => {
    const text = buildSummaryInstructions()
    expect(text).toContain('Never grade')
    expect(text).toContain('Never give medical advice')
  })
})

describe('buildVisitText', () => {
  it('lists the mood, practice outcomes, distress, and a wrapped transcript', async () => {
    const text = buildVisitText(await busyVisit())
    expect(text).toContain('Person: Walt')
    expect(text).toContain('Mood chosen at the start: happy')
    expect(text).toContain('Practice question: "Who is your helper today?"')
    expect(text).toContain('Practice answers in order: correct')
    expect(text).toContain('Moments marked as distress:')
    expect(text).toContain('- mild (home):')
    expect(text).toMatch(/<transcript>\n[\s\S]+\n<\/transcript>$/)
  })

  it('removes angle brackets from spoken lines', async () => {
    const text = buildVisitText(await busyVisit())
    const inside = text.slice(text.indexOf('<transcript>') + '<transcript>'.length, text.indexOf('</transcript>'))
    expect(inside).not.toMatch(/[<>]/)
    expect(inside).toContain('Walt: I drove a b big /b truck')
  })

  it('handles a visit with no words, no practice, and no distress', async () => {
    const text = buildVisitText(await quietVisit())
    expect(text).toContain('Mood chosen at the start: not chosen')
    expect(text).not.toContain('Practice question')
    expect(text).not.toContain('Moments marked as distress')
    expect(text).toContain('Visit finished normally: no')
  })
})

describe('scriptedSummary', () => {
  const FORBIDDEN = /failed|declined|improved|remembered/i

  it('is a valid, plainly scripted summary that lists distress actions', async () => {
    const input = await busyVisit()
    const summary = scriptedSummary(input)
    expect(() => VisitSummarySchema.parse(summary)).not.toThrow()
    expect(summary.generatedBy).toBe('scripted')
    expect(summary.engagement).toBe(3)
    expect(summary.distressNotes).toEqual(input.result.distressEvents.map((e) => e.laneAction))
    expect(summary.distressNotes.length).toBe(1)
    expect(summary.srtProgress).toContain('1 of 1')
    expect(summary.moodArc).toContain('happy')
    expect(JSON.stringify(summary)).not.toMatch(FORBIDDEN)
  })

  it('uses 3 for engagement when there are no readings, and keeps readings in 1 to 5', async () => {
    const input = await quietVisit()
    expect(scriptedSummary(input).engagement).toBe(3)
    const withReadings = (engagement: number[]): VisitResult => ({ ...input.result, engagement })
    expect(scriptedSummary({ ...input, result: withReadings([5, 5, 4]) }).engagement).toBe(5)
    expect(scriptedSummary({ ...input, result: withReadings([1, 2]) }).engagement).toBe(2)
    expect(scriptedSummary({ ...input, result: withReadings([0]) }).engagement).toBe(1)
    expect(scriptedSummary({ ...input, result: withReadings([9]) }).engagement).toBe(5)
  })

  it('copes with an empty visit', async () => {
    const summary = scriptedSummary(await quietVisit())
    expect(() => VisitSummarySchema.parse(summary)).not.toThrow()
    expect(summary.highlights).toEqual([])
    expect(summary.distressNotes).toEqual([])
    expect(summary.moodArc).toBe('No mood was chosen at the start.')
    expect(summary.srtProgress).toBeUndefined()
  })
})

describe('summarizeVisit', () => {
  it('asks the AI with the instructions and the visit text', async () => {
    const fake = createFakeProvider()
    const input = await busyVisit()
    const outcome = await summarizeVisit(fake.provider, input)
    expect(outcome.source).toBe('ai')
    expect(outcome.summary.generatedBy).toBe('ai')
    expect(outcome.problem).toBeUndefined()
    expect(fake.summaryCalls).toHaveLength(1)
    expect(fake.summaryCalls[0].instructions).toBe(buildSummaryInstructions())
    expect(fake.summaryCalls[0].visitText).toBe(buildVisitText(input))
  })

  it('falls back to the scripted summary and never throws', async () => {
    const fake = createFakeProvider({ summaryError: new AiError('offline') })
    const outcome = await summarizeVisit(fake.provider, await busyVisit())
    expect(outcome.source).toBe('scripted')
    expect(outcome.summary.generatedBy).toBe('scripted')
    expect(outcome.problem?.kind).toBe('offline')
  })

  it('turns an unexpected failure into a problem for the caretaker', async () => {
    const provider = {
      ...createFakeProvider().provider,
      summarizeVisit: () => Promise.reject(new TypeError('boom')),
    }
    const outcome = await summarizeVisit(provider, await quietVisit())
    expect(outcome.source).toBe('scripted')
    expect(outcome.problem).toBeInstanceOf(AiError)
  })
})
