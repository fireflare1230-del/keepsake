/**
 * ProxyProvider: a placeholder for the future.
 *
 * One day Keepsake may talk to a small server of its own that holds the
 * Anthropic key, checks who is calling, and enforces spending caps (see
 * docs/ARCHITECTURE.md §7). That server does not exist. This class has the
 * same shape as the real provider so that day needs no changes to screens;
 * until then every call says, plainly, that it is not set up.
 */
import type { VisitSummary } from '../data/schemas'
import { AiError } from './errors'
import type { LaneTurn } from './laneTurn'
import type { AiProvider, KeyTestResult } from './types'

export class ProxyProvider implements AiProvider {
  chatTurn(): Promise<LaneTurn> {
    return Promise.reject(new AiError('not-configured'))
  }

  summarizeVisit(): Promise<VisitSummary> {
    return Promise.reject(new AiError('not-configured'))
  }

  testKey(): Promise<KeyTestResult> {
    return Promise.resolve({ ok: false, message: new AiError('not-configured').caretakerMessage })
  }
}
