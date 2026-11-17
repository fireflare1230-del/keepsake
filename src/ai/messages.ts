/**
 * Turns this visit's conversation into the `messages` the AI service expects.
 *
 * Rules that keep it safe, cheap, and valid:
 *  - What the person says is plain text. Angle brackets are removed from it,
 *    so their words can never look like one of the app's own notes.
 *  - The app's stage directions travel in `<app_note>` tags inside the user
 *    turn. Lane's rules explain that these come from the app, not the person.
 *  - Earlier turns are always written the same way, byte for byte, so the
 *    service can reuse its cache of the conversation so far.
 *  - A long visit is shortened in steps: the oldest turns are replaced by one
 *    short note naming the topics covered. Raw transcripts of earlier visits
 *    are never sent at all.
 */
import { serializeLaneTurn } from './laneTurn'
import type { ChatTurn } from './types'

/** Above this many turns, the oldest are folded into a one-line note. */
export const MAX_TURNS = 40
/** At least this many of the most recent turns are always kept in full. */
export const KEEP_TURNS = 24
/** The cut point only moves in steps this big, so the cache survives between steps. */
const TRIM_STEP = 8
const MAX_PERSON_CHARS = 2000

export interface ApiTextBlock {
  type: 'text'
  text: string
  cache_control?: { type: 'ephemeral' }
}

export interface ApiMessage {
  role: 'user' | 'assistant'
  content: ApiTextBlock[]
}

/** Remove anything that could pass for markup, and cap the length. */
export function plainText(text: string, maxChars = MAX_PERSON_CHARS): string {
  return text
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars)
}

export function appNote(text: string): string {
  return `<app_note>${plainText(text, 4000)}</app_note>`
}

/** Fold the oldest turns of a long visit into one short note. Pure. */
export function trimTurns(turns: ChatTurn[]): ChatTurn[] {
  if (turns.length <= MAX_TURNS) return turns
  let start = Math.floor((turns.length - KEEP_TURNS) / TRIM_STEP) * TRIM_STEP
  // The kept part must open with the person or the app, never with Lane.
  while (start < turns.length && turns[start].role === 'lane') start += 1

  const topics: string[] = []
  for (const turn of turns.slice(0, start)) {
    const topic = turn.role === 'lane' ? turn.turn.memoryTopic : null
    if (topic && !topics.includes(topic)) topics.push(topic)
  }
  const covered = topics.length
    ? `So far you and the person talked about: ${topics.slice(-8).join('; ')}.`
    : 'So far you and the person had a gentle chat.'
  const note: ChatTurn = {
    role: 'app',
    text: `The earlier part of this visit was shortened to save space. ${covered} Carry on naturally from here.`,
  }
  return [note, ...turns.slice(start)]
}

/** The conversation as API messages: starts and ends with a user message. */
export function buildMessages(turns: ChatTurn[]): ApiMessage[] {
  const messages: ApiMessage[] = []
  const push = (role: ApiMessage['role'], text: string) => {
    const last = messages[messages.length - 1]
    if (last && last.role === role) last.content.push({ type: 'text', text })
    else messages.push({ role, content: [{ type: 'text', text }] })
  }

  for (const turn of trimTurns(turns)) {
    if (turn.role === 'lane') {
      // The service requires the first message to come from the user side.
      if (!messages.length) push('user', appNote('The visit has started.'))
      push('assistant', serializeLaneTurn(turn.turn))
    } else if (turn.role === 'app') {
      const note = plainText(turn.text, 4000)
      if (note) push('user', appNote(note))
    } else {
      const said = plainText(turn.text)
      push('user', said || appNote('The person did not say anything.'))
    }
  }

  const last = messages[messages.length - 1]
  if (!last) push('user', appNote('The visit has started.'))
  else if (last.role === 'assistant') push('user', appNote('Please continue.'))
  return messages
}
