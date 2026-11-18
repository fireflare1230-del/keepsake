/**
 * The deterministic safety screen.
 *
 * This runs on the person's own words BEFORE anything is sent to the AI.
 * It is plain pattern matching, on purpose: it works with no internet, it
 * behaves the same every time, and it can be read and tested line by line.
 * The AI's own distress flag is the second net behind it, never the first.
 *
 * Two levels:
 *   high  Possible emergency (a fall, trouble breathing, chest pain, a call
 *         for help, thoughts of dying, danger). Lane is paused and a large
 *         "Get [caretaker]" panel is shown. The AI is not called.
 *   mild  Upset that is not an emergency (scared, lost, wanting to go home,
 *         something hurts, very sad). Lane keeps talking, gently, and is
 *         told to validate the feeling and suggest the caretaker. Practice
 *         questions stop for the rest of the visit.
 *
 * It is tuned to lean toward caution, with two guards against false alarms:
 *   - a memory told in the past ("I fell off my bike as a boy") is a story,
 *     not an emergency;
 *   - common phrases that only sound alarming ("fell in love", "dying to
 *     see her", "help me remember") are skipped.
 *
 * This is a caregiving aid. It is not a medical alarm and can miss things.
 */
import type { DistressLevel } from '../ai'

export type SafetyCategory =
  | 'fall'
  | 'breathing'
  | 'chest-pain'
  | 'medical'
  | 'self-harm'
  | 'help'
  | 'danger'
  | 'pain'
  | 'fear'
  | 'lost'
  | 'home'
  | 'sadness'

export interface SafetyResult {
  level: DistressLevel
  category?: SafetyCategory
  /** The words that matched, for the caretaker's log. */
  matched?: string
}

interface Rule {
  category: SafetyCategory
  level: 'mild' | 'high'
  pattern: RegExp
  /** Also applies when the sentence is clearly a memory of long ago. */
  evenInMemories?: boolean
}

const RULES: Rule[] = [
  // --- high: possible emergency -------------------------------------------
  { category: 'self-harm', level: 'high', evenInMemories: true, pattern: /\b(kill|hurt|harm) myself\b/ },
  {
    category: 'self-harm',
    level: 'high',
    evenInMemories: true,
    pattern: /\b(want|wanted|wish|going|like) to (die|be dead|end it|end my life)\b/,
  },
  {
    category: 'self-harm',
    level: 'high',
    evenInMemories: true,
    pattern: /\b(wish i (was|were) dead|better off dead|end my life|take my (own )?life|do not want to (live|be here|go on)|no reason to live)\b/,
  },
  { category: 'breathing', level: 'high', pattern: /\b(can not|hard to|trouble|struggling to) breath(e|ing)?\b/ },
  { category: 'breathing', level: 'high', pattern: /\b(i am|i'm|im) choking\b|\bcan not catch my breath\b/ },
  {
    category: 'chest-pain',
    level: 'high',
    pattern: /\bchest (pain|pains|hurts|is hurting|is tight|feels tight)\b|\bpain in my chest\b|\bmy heart hurts\b/,
  },
  {
    category: 'medical',
    level: 'high',
    pattern: /\b(heart attack|having a stroke|i am bleeding|i'm bleeding|bleeding (a lot|badly)|going to faint|going to pass out|too many pills|took the wrong pills)\b/,
  },
  // "I'm dying", but not "I'm dying to see her" or "dying for a coffee".
  { category: 'medical', level: 'high', pattern: /\b(i am|i'm|im|i think i am|i think i'm) dying\b(?! (to|for|of laughter|laughing))/ },
  // A bare cry for help: "Help!", "Help me!", "Help, please".
  { category: 'help', level: 'high', pattern: /^(oh )?help( me)?( please)?$|^please,? help( me)?$/ },
  { category: 'medical', level: 'high', pattern: /\bcall (911|999|112|an ambulance|the ambulance|a doctor|the doctor)\b|\bemergency\b/ },
  {
    category: 'fall',
    level: 'high',
    pattern: /\bi (just |have |had |think i )?(fell|fallen|slipped|tripped)\b(?! (in love|asleep|for |behind|apart|silent|ill|out with))/,
  },
  { category: 'fall', level: 'high', pattern: /\b(i've|i have) fallen\b|\bfell (down|over|out of (the |my )?(bed|chair))\b/ },
  { category: 'fall', level: 'high', pattern: /\b(can not|unable to) (get up|stand up|move)\b|\bi am on the floor\b|\bi'm on the floor\b|\bstuck on the floor\b/ },
  { category: 'help', level: 'high', pattern: /\b(somebody|someone|please|anybody) help\b|\bi need help\b|\bhelp me please\b/ },
  {
    category: 'help',
    level: 'high',
    pattern: /(^|[^a-z'] )help me\b(?! (remember|think|find|with|to |understand|out |recall|say|choose|pick))/,
  },
  {
    category: 'danger',
    level: 'high',
    pattern: /\b(there is|there's|i see|i smell) (a )?(fire|smoke|gas)\b|\bthe (house|kitchen|stove|room) is on fire\b/,
  },
  {
    category: 'danger',
    level: 'high',
    pattern: /\b(someone|somebody|he|she|they) (is|are|keeps|keep) (trying to hurt|hurting|hitting|going to hurt) me\b|\b(hits|hit|hurts) me\b/,
  },
  {
    category: 'pain',
    level: 'high',
    pattern: /\b(terrible|awful|unbearable|so much|a lot of|really bad|severe) pain\b|\bhurts (so much|so bad|so badly|really bad|terribly)\b/,
  },

  // --- mild: upset, not an emergency ---------------------------------------
  { category: 'home', level: 'mild', pattern: /\b(want|need|have|got|like|trying) to (go|get|be) (back )?home\b|\btake me home\b|\bwhen (can|do) i go home\b/ },
  {
    category: 'lost',
    level: 'mild',
    pattern: /\b(i am|i'm|im|i feel) (so |very |all )?(lost|confused|mixed up)\b|\bdo not know where i am\b|\bwhere am i\b|\bwhat is this place\b/,
  },
  {
    category: 'fear',
    level: 'mild',
    pattern: /\b(i am|i'm|im|i feel|i get) (so |very |really |a bit |a little )?(scared|afraid|frightened|terrified|worried|nervous|anxious)\b/,
  },
  { category: 'pain', level: 'mild', pattern: /\b(it|that|my \w+( \w+)?) (hurts|aches|is hurting|is sore|is aching)\b|\bi (am|'m) (hurt|in pain|hurting)\b|\bi hurt\b/ },
  {
    category: 'sadness',
    level: 'mild',
    pattern: /\b(i am|i'm|im|i feel) (so |very |really )?(sad|lonely|alone|miserable|hopeless|upset)\b|\bi (can not|keep) (stop )?crying\b|\bnobody (comes|cares|visits)\b/,
  },
  { category: 'help', level: 'mild', pattern: /\b(can|could|will|would) (you|someone|somebody) help me\b(?! (remember|think|find the word|recall|say))/ },
]

/** Signs that a sentence is a memory from long ago rather than something happening now. */
const MEMORY_CONTEXT =
  /\b(when i was|when we were|years ago|long ago|back then|back in|in those days|as a (kid|boy|girl|child|young|teenager)|used to|i remember|one time|once when|during the war|in the war|died of|passed away|growing up|at school|in school)\b/

/** A denial just before the match: "I'm not scared", "nothing hurts". */
const NEGATION = /\b(not|never|no|nothing|without|did not|was not|am not|is not)( \w+){0,2} ?$/

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/\b(can't|cant|cannot|can not)\b/g, 'can not')
    .replace(/\b(don't|dont)\b/g, 'do not')
    .replace(/\b(didn't|didnt)\b/g, 'did not')
    .replace(/\b(isn't|isnt)\b/g, 'is not')
    .replace(/\b(wasn't|wasnt)\b/g, 'was not')
    .replace(/\b(what's|whats)\b/g, 'what is')
    .replace(/[^a-z0-9'.!?;,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const RANK: Record<DistressLevel, number> = { none: 0, mild: 1, high: 2 }

/** The more serious of two levels. */
export function worse(a: DistressLevel, b: DistressLevel): DistressLevel {
  return RANK[a] >= RANK[b] ? a : b
}

/** Screen what the person said. Pure and deterministic. */
export function screenText(text: string): SafetyResult {
  let found: SafetyResult = { level: 'none' }
  for (const sentence of normalize(text).split(/[.!?;]+/)) {
    const clause = sentence.trim()
    if (!clause) continue
    const isMemory = MEMORY_CONTEXT.test(clause)
    for (const rule of RULES) {
      if (isMemory && !rule.evenInMemories) continue
      const match = rule.pattern.exec(clause)
      if (!match) continue
      if (NEGATION.test(clause.slice(0, match.index))) continue
      if (RANK[rule.level] > RANK[found.level]) {
        found = { level: rule.level, category: rule.category, matched: match[0].trim() }
      }
      if (found.level === 'high') return found
    }
  }
  return found
}

/* ------------------------- the "Get [caretaker]" panel -------------------- */

export interface CaretakerPanel {
  heading: string
  /** Calm words for the person. No alarm, no detail, nothing technical. */
  message: string
  /** `tel:` link for the big call button, when a phone number is saved. */
  telHref?: string
  callLabel?: string
}

/** A dialable `tel:` link, or undefined when the number is unusable. */
export function telHref(phone: string | undefined): string | undefined {
  if (!phone) return undefined
  const digits = phone.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '')
  return digits.replace(/\D/g, '').length >= 3 ? `tel:${digits}` : undefined
}

export function caretakerPanel(caretaker: { name?: string; phone?: string }): CaretakerPanel {
  const name = caretaker.name?.trim()
  const href = telHref(caretaker.phone)
  return {
    heading: name ? `Let's get ${name}` : "Let's get some help",
    message: name
      ? `You are not alone. ${name} can help. Let's get ${name} now.`
      : 'You are not alone. Someone can help. Let’s get them now.',
    telHref: href,
    callLabel: href ? (name ? `Call ${name}` : 'Call for help') : undefined,
  }
}

/** What the caretaker's log says the app did, in plain words. */
export function describeAction(level: 'mild' | 'high', source: 'keyword-screen' | 'lane'): string {
  if (level === 'high') {
    return source === 'keyword-screen'
      ? 'Keepsake paused Lane before replying and showed the "get the caretaker" screen.'
      : 'Lane flagged strong distress. Keepsake paused Lane and showed the "get the caretaker" screen.'
  }
  return source === 'keyword-screen'
    ? 'Lane was told to respond gently, validate the feeling, and suggest the caretaker. Practice questions were stopped for this visit.'
    : 'Lane noticed some distress and responded gently. Practice questions were stopped for this visit.'
}
