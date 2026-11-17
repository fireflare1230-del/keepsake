/**
 * LaneTurn: the exact shape of one reply from Lane.
 *
 * It is defined twice, on purpose:
 *
 *  - `LANE_TURN_JSON_SCHEMA` is sent to the AI service, which then can only
 *    answer in this shape ("structured output"). The service does not
 *    support length limits, so they are written as descriptions there.
 *  - `LaneTurnSchema` (zod) is the strict check on our side, with the real
 *    limits. Nothing reaches the screen without passing it.
 *
 * `parseLaneTurn` sits between the two: it tidies harmless slips (an extra
 * quick reply, a missing "I'd like to stop") and rejects anything else, so
 * the provider can retry once and then fall back to a safe line.
 */
import * as z from 'zod'

export const MAX_MESSAGE_CHARS = 280
export const MAX_REPLY_CHARS = 40
export const MIN_QUICK_REPLIES = 3
export const MAX_QUICK_REPLIES = 4

/** Always offered, on every turn, so the person can end the visit at any time. */
export const STOP_REPLY = "I'd like to stop"

export const TRACKS = ['reminiscence', 'srt', 'closing'] as const
export const DISTRESS_LEVELS = ['none', 'mild', 'high'] as const
export const SRT_PHASES = ['cue', 'model', 'recall'] as const

export const LaneTurnSchema = z.object({
  track: z.enum(TRACKS),
  distress: z.object({
    level: z.enum(DISTRESS_LEVELS),
    reason: z.string().nullable(),
  }),
  memoryTopic: z.string().nullable(),
  srt: z
    .object({
      targetId: z.string().min(1),
      phase: z.enum(SRT_PHASES),
      expected: z.string(),
    })
    .nullable(),
  message: z.string().min(1).max(MAX_MESSAGE_CHARS),
  quickReplies: z
    .array(z.string().min(1).max(MAX_REPLY_CHARS))
    .min(MIN_QUICK_REPLIES)
    .max(MAX_QUICK_REPLIES)
    .refine((replies) => replies.includes(STOP_REPLY), {
      message: `Quick replies must include "${STOP_REPLY}".`,
    }),
  engagementSignal: z.number().int().min(1).max(5),
})

export type LaneTurn = z.output<typeof LaneTurnSchema>
export type DistressLevel = (typeof DISTRESS_LEVELS)[number]
export type Track = (typeof TRACKS)[number]

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })

/**
 * The same shape for the AI service. The order of properties is the order
 * the model writes them, so the decisions (track, distress) come before the
 * words. Only features the service supports are used: no length limits.
 */
export const LANE_TURN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['track', 'distress', 'memoryTopic', 'srt', 'message', 'quickReplies', 'engagementSignal'],
  properties: {
    track: {
      type: 'string',
      enum: [...TRACKS],
      description: 'What this turn is doing: sharing memories, a practice question, or winding down.',
    },
    distress: {
      type: 'object',
      additionalProperties: false,
      required: ['level', 'reason'],
      properties: {
        level: { type: 'string', enum: [...DISTRESS_LEVELS] },
        reason: nullable({
          type: 'string',
          description: 'A few plain words for the caretaker. null when level is "none".',
        }),
      },
    },
    memoryTopic: nullable({
      type: 'string',
      description: 'Two to five words naming the memory being talked about, or null.',
    }),
    srt: nullable({
      type: 'object',
      additionalProperties: false,
      required: ['targetId', 'phase', 'expected'],
      properties: {
        targetId: { type: 'string' },
        phase: { type: 'string', enum: [...SRT_PHASES] },
        expected: { type: 'string', description: 'The answer being practiced.' },
      },
    }),
    message: {
      type: 'string',
      description: `What Lane says. At most ${MAX_MESSAGE_CHARS} characters and 3 short sentences. Plain text only.`,
    },
    quickReplies: {
      type: 'array',
      items: { type: 'string' },
      description: `Exactly 3 or 4 replies the person can tap, each at most ${MAX_REPLY_CHARS} characters. Include one easy yes/no or feeling reply. The last one is always "${STOP_REPLY}".`,
    },
    engagementSignal: {
      type: 'integer',
      enum: [1, 2, 3, 4, 5],
      description: 'How engaged the person seemed in their last reply. 3 when unsure.',
    },
  },
} as const

/** Gentle stand-ins used only to bring a short list of replies up to three. */
const PADDING_REPLIES = ['Yes', "I'm not sure", 'Tell me more']

function tidyText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[*_#`]+/g, '') // no markdown: the screen shows plain text
    .replace(/\s+/g, ' ')
    .trim()
}

/** Keep whole sentences that fit. Never cut a sentence in the middle. */
function fitMessage(message: string): string {
  if (message.length <= MAX_MESSAGE_CHARS) return message
  const sentences = message.match(/[^.!?]+[.!?]+["')\]]*\s*/g) ?? []
  let fitted = ''
  for (const sentence of sentences) {
    if ((fitted + sentence).trimEnd().length > MAX_MESSAGE_CHARS) break
    fitted += sentence
  }
  // Nothing fits: return it unchanged so the strict check rejects it.
  return fitted.trim() || message
}

function tidyReplies(value: unknown): string[] {
  const seen = new Set<string>()
  const replies: string[] = []
  for (const raw of Array.isArray(value) ? value : []) {
    const reply = tidyText(raw)
    const key = reply.toLowerCase()
    if (!reply || reply.length > MAX_REPLY_CHARS || seen.has(key)) continue
    if (key === STOP_REPLY.toLowerCase()) continue // added back last, below
    seen.add(key)
    replies.push(reply)
  }
  const kept = replies.slice(0, MAX_QUICK_REPLIES - 1)
  for (const padding of PADDING_REPLIES) {
    if (kept.length >= MIN_QUICK_REPLIES - 1) break
    if (!seen.has(padding.toLowerCase())) kept.push(padding)
  }
  return [...kept, STOP_REPLY]
}

/**
 * Check a reply from the AI. Returns a valid LaneTurn or throws (a ZodError).
 * Small slips in the tap-replies and spacing are repaired; meaning never is.
 */
export function parseLaneTurn(raw: unknown): LaneTurn {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return LaneTurnSchema.parse(raw)
  const input = raw as Record<string, unknown>
  const distress = (input.distress ?? {}) as Record<string, unknown>
  const level = distress.level
  return LaneTurnSchema.parse({
    ...input,
    distress: {
      level,
      reason: level === 'none' ? null : tidyText(distress.reason) || null,
    },
    memoryTopic: tidyText(input.memoryTopic) || null,
    message: fitMessage(tidyText(input.message)),
    quickReplies: tidyReplies(input.quickReplies),
  })
}

/**
 * A LaneTurn as text, always written the same way. Earlier turns are re-sent
 * to the AI on every request; identical text keeps the prompt cache valid.
 */
export function serializeLaneTurn(turn: LaneTurn): string {
  return JSON.stringify({
    track: turn.track,
    distress: { level: turn.distress.level, reason: turn.distress.reason },
    memoryTopic: turn.memoryTopic,
    srt: turn.srt
      ? { targetId: turn.srt.targetId, phase: turn.srt.phase, expected: turn.srt.expected }
      : null,
    message: turn.message,
    quickReplies: turn.quickReplies,
    engagementSignal: turn.engagementSignal,
  })
}

/** What the person sees when the AI cannot answer. Calm, and never technical. */
export const BREATHER_MESSAGE = "Let's take a little breather. We can sit quietly for a moment."

/** The safe canned turn used when the AI is unavailable or its reply is unusable. */
export function breatherTurn(): LaneTurn {
  return {
    track: 'reminiscence',
    distress: { level: 'none', reason: null },
    memoryTopic: null,
    srt: null,
    message: BREATHER_MESSAGE,
    quickReplies: ['That sounds nice', "Let's keep talking", STOP_REPLY],
    engagementSignal: 3,
  }
}
