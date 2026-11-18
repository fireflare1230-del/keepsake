/**
 * A scripted fake AiProvider for tests, plus the fictional sample person
 * ("Walt, 84, retired truck driver") the Lane tests share. No network.
 */
import {
  AiError,
  type AiProvider,
  type ChatContext,
  type LaneTurn,
  type SummaryRequest,
} from '../../ai'
import {
  PatientProfileSchema,
  SRTTargetSchema,
  type PatientProfile,
  type SRTTarget,
  type VisitSummary,
} from '../../data/schemas'

/** One scripted call: tweak the default turn, fail, or never answer. */
export type FakeStep = Partial<LaneTurn> | AiError | 'hang'

export interface FakeProviderOptions {
  script?: FakeStep[]
  /** When set, `summarizeVisit` throws this. */
  summaryError?: AiError
}

export interface FakeProviderHandle {
  provider: AiProvider
  calls: ChatContext[]
  summaryCalls: SummaryRequest[]
}

/** The turn the fake gives when the script has nothing to say. */
export function defaultFakeTurn(context: ChatContext): LaneTurn {
  const last = context.turns[context.turns.length - 1]
  const note = last && last.role === 'app' ? last.text.toLowerCase() : ''
  const track: LaneTurn['track'] = note.includes('srt')
    ? 'srt'
    : note.includes('winding down') || note.includes('goodbye')
      ? 'closing'
      : 'reminiscence'
  return {
    track,
    distress: { level: 'none', reason: null },
    memoryTopic: 'the truck',
    srt: null,
    message: 'That sounds like a good memory. I would love to hear more about the truck.',
    quickReplies: ['Yes', 'Tell me more', "I'd like to stop"],
    engagementSignal: 3,
  }
}

export function createFakeProvider(options: FakeProviderOptions = {}): FakeProviderHandle {
  const calls: ChatContext[] = []
  const summaryCalls: SummaryRequest[] = []
  const script = [...(options.script ?? [])]
  let index = 0

  const provider: AiProvider = {
    chatTurn(context) {
      calls.push({ ...context, turns: structuredClone(context.turns) })
      const step = index < script.length ? script[index] : undefined
      index += 1
      if (step instanceof AiError) return Promise.reject(step)
      if (step === 'hang') {
        return new Promise<LaneTurn>((_resolve, reject) => {
          const { signal } = context
          if (signal?.aborted) reject(new AiError('aborted'))
          else signal?.addEventListener('abort', () => reject(new AiError('aborted')), { once: true })
        })
      }
      return Promise.resolve({ ...defaultFakeTurn(context), ...step })
    },
    summarizeVisit(request) {
      summaryCalls.push(request)
      if (options.summaryError) return Promise.reject(options.summaryError)
      const summary: VisitSummary = {
        overview: 'Walt talked about driving his truck.',
        highlights: ['Walt told a story about the Peterbilt.'],
        moodArc: 'Started the visit feeling calm.',
        topicsThatSparkedJoy: ['the Peterbilt truck'],
        topicsToRevisit: ['Sunday dances'],
        distressNotes: [],
        notes: [],
        engagement: 4,
        suggestedNextPrompt: 'Ask about the long drives west.',
        generatedBy: 'ai',
      }
      return Promise.resolve(summary)
    },
    testKey: () => Promise.resolve({ ok: true, message: 'ok' }),
  }

  return { provider, calls, summaryCalls }
}

/* ---------------------------- the sample person ---------------------------- */

export const T = '2026-11-01T12:00:00.000Z'
export const CARETAKER = { name: 'June', phone: '806-555-0142' }

export function makeWalt(overrides: Partial<Record<string, unknown>> = {}): PatientProfile {
  return PatientProfileSchema.parse({
    id: 'walt',
    name: 'Walter Hill',
    preferredName: 'Walt',
    birthYear: 1942,
    hometown: 'Amarillo, Texas',
    lifeStory: [
      {
        id: 'l1',
        section: 'work',
        title: 'The Peterbilt',
        text: 'Drove a Peterbilt truck for thirty years across Texas.',
        howToTalk: 'He loves talking about the long roads and the coffee stops.',
        createdAt: T,
        updatedAt: T,
      },
      {
        id: 'l2',
        section: 'childhood',
        title: 'The farm',
        text: 'Grew up on a small farm outside Amarillo.',
        howToTalk: 'Ask about the animals, not the chores.',
        createdAt: T,
        updatedAt: T,
      },
    ],
    people: [
      {
        id: 'p1',
        name: 'Ruth',
        relationship: 'wife',
        status: 'deceased',
        preferredResponse: 'Say she loved him and invite a story about the dances.',
      },
      { id: 'p2', name: 'June', relationship: 'daughter', status: 'living' },
      { id: 'p3', name: 'Bill', relationship: 'brother', status: 'unknown' },
    ],
    favorites: {
      sports: ['baseball'],
      drinks: ['black coffee'],
      foods: ['chicken fried steak'],
      shows: ['Gunsmoke'],
      hobbies: ['fishing'],
    },
    memoryPrompts: [
      { id: 'm1', kind: 'music', title: 'Waltz Across Texas', artist: 'Ernest Tubb', createdAt: T },
    ],
    topicsToAvoid: ['the war'],
    createdAt: T,
    updatedAt: T,
    ...overrides,
  })
}

/** The one active practice target. Pass `lastPracticedAt` for one practiced before. */
export function makeTarget(overrides: Partial<Record<string, unknown>> = {}): SRTTarget {
  return SRTTargetSchema.parse({
    id: 't1',
    profileId: 'walt',
    cue: 'Who is your helper today?',
    answer: "My helper's name is Jamie",
    status: 'active',
    createdAt: T,
    updatedAt: T,
    ...overrides,
  })
}

/** A controllable clock. */
export function makeClock(start = Date.UTC(2026, 10, 16, 15, 0)) {
  let now = start
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
  }
}

/** Ids "id-1", "id-2", ... */
export function makeIdCounter(): () => string {
  let n = 0
  return () => {
    n += 1
    return `id-${n}`
  }
}
