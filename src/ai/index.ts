/**
 * The AI layer's front door. Import from `src/ai` (this file) only.
 * This is the only folder in the app allowed to call `fetch`.
 */
import type { AppSettings } from '../data/schemas'
import { DirectBrowserProvider, type DirectBrowserOptions } from './directBrowserProvider'
import { toAiError } from './errors'
import { breatherTurn } from './laneTurn'
import type { AiProvider, ChatContext, ChatOutcome } from './types'

export * from './types'
export * from './errors'
export * from './laneTurn'
export * from './visitSummary'
export * from './usage'
export { buildMessages, trimTurns, plainText, MAX_TURNS, KEEP_TURNS } from './messages'
export { API_URL, API_VERSION, MAX_RETRIES, backoffDelayMs } from './http'
export { DirectBrowserProvider, type DirectBrowserOptions } from './directBrowserProvider'
export { ProxyProvider } from './proxyProvider'

/**
 * The provider for the caretaker's current settings. With no key it still
 * returns a provider; its calls fail with a clear "no key yet" error, which
 * `safeChatTurn` turns into a calm line.
 */
export function createAiProvider(
  settings: Pick<AppSettings, 'apiKey' | 'laneModel' | 'summaryModel'>,
  extra: Pick<DirectBrowserOptions, 'onUsage' | 'deps'> = {}
): AiProvider {
  return new DirectBrowserProvider({
    apiKey: settings.apiKey ?? '',
    laneModel: settings.laneModel,
    summaryModel: settings.summaryModel,
    ...extra,
  })
}

/**
 * Ask Lane for the next turn and never throw. If anything at all goes wrong
 * (no internet, a bad key, an unusable reply), the person gets a calm line
 * from Lane, and `problem` carries the detail for the caretaker.
 *
 * A request the caller cancelled on purpose is the one thing passed through.
 */
export async function safeChatTurn(provider: AiProvider, context: ChatContext): Promise<ChatOutcome> {
  try {
    return { turn: await provider.chatTurn(context), source: 'ai' }
  } catch (error) {
    const problem = toAiError(error)
    if (problem.kind === 'aborted') throw problem
    return { turn: breatherTurn(), source: 'fallback', problem }
  }
}
