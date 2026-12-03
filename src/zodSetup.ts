import { config } from 'zod'

/**
 * Imported first in main.tsx, so it runs before any schema is used.
 *
 * The site's Content-Security-Policy forbids eval. zod's fast mode probes for
 * it with `new Function`, which the browser reports as a policy violation
 * (e2e/csp.built.spec.ts). The eval-free mode does the same checks.
 */
config({ jitless: true })
