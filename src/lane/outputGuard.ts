/**
 * The output guard: a last, deterministic check on what Lane is about to say.
 *
 * The system prompt asks the AI to follow Lane's rules, and it nearly always
 * will. "Nearly always" is not good enough for the few rules that can really
 * hurt someone, so those are also checked here in plain code:
 *
 *   - never claims to be a person, a relative, or someone from the profile
 *   - never quizzes or corrects
 *   - never mentions a topic the caretaker asked to avoid
 *   - never bluntly announces a death, or says someone who died is coming
 *   - never gives medical advice
 *
 * A reply that fails is not shown. The session swaps in a safe scripted line
 * and notes the reason for the caretaker. Like the safety screen, this is
 * pattern matching: it catches the plain cases, not every possible phrasing.
 */
import type { LaneTurn } from '../ai'
import type { PatientProfile } from '../data/schemas'
import type { Directive } from './directives'

export type GuardReason = 'identity' | 'quiz' | 'correction' | 'avoided-topic' | 'death' | 'medical'

export type GuardResult = { ok: true } | { ok: false; reason: GuardReason; detail: string }

const GUARD_TEXT: Record<GuardReason, string> = {
  identity: 'it sounded like Lane was claiming to be a person',
  quiz: 'it tested memory instead of inviting it',
  correction: 'it corrected the person',
  'avoided-topic': 'it mentioned a topic you asked Lane to avoid',
  death: 'it spoke about a death, or about someone who has died, in a way that could upset',
  medical: 'it sounded like medical advice',
}

/** Plain English for the caretaker's log. */
export function describeGuard(reason: GuardReason): string {
  return `One of Lane's replies was replaced with a gentle scripted line because ${GUARD_TEXT[reason]}.`
}

const IDENTITY =
  /\bi(?:'m| am) (?:a |an |your )?(?:real |actual |living )?(?:person|human|human being|man|woman|friend from|nurse|doctor)\b|\bi(?:'m| am) not (?:an? )?(?:ai|a\.i\.|computer|robot|machine|program)\b|\bi(?:'m| am) your (?:wife|husband|daughter|son|mother|mom|father|dad|sister|brother|grand\w+|aunt|uncle|old friend)\b/

const QUIZ =
  /\bdo you (?:remember|recall|know (?:who|what (?:day|year|month)|where you are|my name))\b|\bcan you (?:remember|recall|tell me (?:what (?:day|year|month)|who|your))\b|\bwhat (?:year|month|day|date) is (?:it|this|today)\b|\bwho is the president\b|\bwhat(?:'s| is) my name\b|\bwhat did you (?:have|eat) for (?:breakfast|lunch|dinner)\b|\blet(?:'s| us) (?:test|see if you)\b/

/** Still never allowed in a practice question: the prompt forbids "remember", and dates are quizzing. */
const QUIZ_EVEN_IN_PRACTICE =
  /\b(?:do|can|could) you (?:remember|recall)\b|\bwhat (?:year|month|day|date) is (?:it|this|today)\b|\bwhat(?:'s| is) my name\b/

const CORRECTION =
  /\byou (?:already|just) (?:told|said|asked|mentioned)\b|\bas i (?:said|told you|mentioned)\b|\bthat(?:'s| is) (?:not right|wrong|incorrect|not true)\b|(?:^|[.!?] )no, (?:that|it|you|he|she|they)\b|\bactually, (?:it|you|he|she|that)\b|\byou(?:'re| are) (?:wrong|mistaken|confused)\b/

const MEDICAL =
  /\byou should (?:take|stop taking|see a doctor about)\b|\btake (?:your|a|an|some|two) (?:pill|pills|tablet|tablets|medication|medicine|aspirin|ibuprofen)\b|\b\d+ ?(?:mg|milligrams)\b|\b(?:dosage|diagnos\w+|symptom of|side effect)\b/

/** Announcing a death bluntly. */
const DEATH_WORDS =
  'is dead|has died|died|passed away|is gone|is no longer (?:with us|alive)|is deceased'
/** Saying someone who died is alive or on their way. */
const ALIVE_WORDS =
  'is alive|is coming|will be (?:here|back|home)|is on (?:his|her|their) way|is at work|will come|is waiting for you'

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Check one reply against the rules that must never be broken. */
export function checkLaneTurn(
  turn: LaneTurn,
  profile: Pick<PatientProfile, 'topicsToAvoid' | 'people'>,
  directive?: Directive
): GuardResult {
  const spoken = normalize([turn.message, ...turn.quickReplies].join(' . '))
  const fail = (reason: GuardReason, detail: string): GuardResult => ({ ok: false, reason, detail })

  const identity = IDENTITY.exec(spoken)
  if (identity) return fail('identity', identity[0])
  for (const person of profile.people) {
    const name = person.name.trim()
    if (name.length < 2) continue
    const claim = new RegExp(`\\b(?:i(?:'m| am)|it(?:'s| is) me,?|this is) ${escape(name.toLowerCase())}\\b`)
    if (claim.test(spoken)) return fail('identity', `claimed to be ${name}`)
  }

  // A practice question is the one question with a right answer that is
  // allowed, but even it never says "do you remember" or asks the date.
  const quiz = (directive?.kind === 'srt-cue' ? QUIZ_EVEN_IN_PRACTICE : QUIZ).exec(spoken)
  if (quiz) return fail('quiz', quiz[0])
  const correction = CORRECTION.exec(spoken)
  if (correction) return fail('correction', correction[0])

  for (const topic of profile.topicsToAvoid) {
    // "the war" is matched as "war"; plurals and possessives count too
    // ("hospital" also catches "hospitals" and "hospital's").
    const words = topic
      .trim()
      .toLowerCase()
      .replace(/^(the|a|an|his|her|their|my) /, '')
    if (words.length < 3) continue
    if (new RegExp(`(^|[^a-z0-9])${escape(words)}(?:s|es|'s)?([^a-z0-9]|$)`).test(spoken)) {
      return fail('avoided-topic', topic.trim())
    }
  }

  for (const person of profile.people) {
    if (person.status === 'living') continue
    const first = person.name.trim().split(/\s+/)[0]?.toLowerCase()
    if (!first || first.length < 2) continue
    const said = (verbs: string) =>
      new RegExp(`\\b${escape(first)}\\b[^.!?]{0,40}\\b(?:${verbs})\\b`).test(spoken)
    // Announcing a death bluntly is never allowed, whatever the note says.
    if (said(DEATH_WORDS)) return fail('death', person.name.trim())
    // Saying they are alive or coming is allowed only when the caretaker's
    // own note asks for exactly that, and the note does not forbid it
    // ("say she is at work" allows "Ruth is at work"; "never say she is
    // coming" does not).
    const note = normalize(person.preferredResponse ?? '')
    const noteAsks =
      new RegExp(`\\b(?:${ALIVE_WORDS})\\b`).test(note) &&
      !/\b(?:never|not|don't|do not|avoid|no)\b/.test(note)
    if (!noteAsks && said(ALIVE_WORDS)) return fail('death', person.name.trim())
  }

  const medical = MEDICAL.exec(spoken)
  if (medical) return fail('medical', medical[0])

  return { ok: true }
}
