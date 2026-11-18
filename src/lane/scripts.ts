/**
 * Scripted lines: what Lane says without the AI.
 *
 * Two uses:
 *  - The greeting is always scripted. It needs no network, so a visit can
 *    always begin, and it always says plainly that Lane is an AI.
 *  - When the AI is unavailable (no key, no internet, an unusable reply, or
 *    a reply the output guard rejected), each kind of turn has a safe line
 *    here, so the visit continues calmly instead of stopping on an error.
 *
 * Every line follows Lane's own rules: short, warm, adult, no quizzing.
 */
import { BREATHER_MESSAGE, STOP_REPLY, type LaneTurn } from '../ai'
import type { Directive } from './directives'

export interface ScriptContext {
  preferredName: string
  caretakerName?: string
}

function turn(
  message: string,
  replies: [string, string] | [string, string, string],
  extra: Partial<Pick<LaneTurn, 'track' | 'distress' | 'srt'>> = {}
): LaneTurn {
  return {
    track: extra.track ?? 'reminiscence',
    distress: extra.distress ?? { level: 'none', reason: null },
    memoryTopic: null,
    srt: extra.srt ?? null,
    message,
    quickReplies: [...replies, STOP_REPLY],
    engagementSignal: 3,
  }
}

export function timeGreeting(hour: number): string {
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

/**
 * The opening line. The screen shows the mood cards under it, so its quick
 * replies are only a fallback for a screen that shows none.
 */
export function greetingTurn(context: ScriptContext, hour: number): LaneTurn {
  const name = context.preferredName.trim()
  return turn(
    `${timeGreeting(hour)}${name ? `, ${name}` : ''}. I'm Lane, your AI companion. How are you feeling today?`,
    ["I'm doing all right", "I'm not sure"]
  )
}

/** A safe line for this kind of turn, used when the AI cannot supply one. */
export function scriptedTurn(directive: Directive, context: ScriptContext): LaneTurn {
  const name = context.preferredName.trim()
  const caretaker = context.caretakerName?.trim()
  const withName = name ? `, ${name}` : ''

  switch (directive.kind) {
    case 'mood':
      return turn(`Thank you for telling me${withName}. I'm glad to be here with you.`, [
        'Thank you',
        "Let's chat",
      ])
    case 'memories':
      return turn(BREATHER_MESSAGE, ['That sounds nice', "Let's keep talking"])
    case 'resume':
      return turn(`It's good to be with you${withName}. We can sit together for a while.`, [
        'That sounds nice',
        "Let's keep talking",
      ])
    case 'comfort':
      return turn(
        caretaker
          ? `That sounds hard. You are not alone. Let's get ${caretaker}.`
          : "That sounds hard. You are not alone. Let's get someone to help.",
        ['Yes, please', "I'm all right"],
        { distress: { level: 'mild', reason: 'The person seemed upset.' } }
      )
    case 'srt-model': {
      const srt = { targetId: directive.targetId, phase: 'model' as const, expected: directive.answer }
      return turn(
        `Here is something good to know. ${sentence(directive.answer)} Would you say that with me?`,
        ['Yes', "I'm not sure"],
        { track: 'srt', srt }
      )
    }
    case 'srt-cue': {
      const srt = { targetId: directive.targetId, phase: 'cue' as const, expected: directive.answer }
      return turn(sentence(directive.cue, '?'), ["I'm not sure", 'Can you tell me?'], { track: 'srt', srt })
    }
    case 'srt-affirm': {
      const srt = { targetId: directive.targetId, phase: 'recall' as const, expected: directive.answer }
      return turn(`Yes. ${sentence(directive.answer)} Thank you.`, ['Thank you', "Let's keep talking"], {
        track: 'srt',
        srt,
      })
    }
    case 'wind-down':
      return turn(`It has been good to talk with you today${withName}.`, ['It was nice', 'Thank you'], {
        track: 'closing',
      })
    case 'goodbye':
      return turn(
        `Thank you for talking with me today${withName}. ${caretaker ? `${caretaker} is nearby. ` : ''}Goodbye for now.`,
        ['Goodbye, Lane', 'Thank you'],
        { track: 'closing' }
      )
  }
}

/** Make sure a caretaker-written phrase ends like a sentence. */
function sentence(text: string, end = '.'): string {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}${end}`
}
