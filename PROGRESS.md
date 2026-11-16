# Keepsake rebuild progress

## Current phase

Phase 0 (inspect, plan, guardrails) is DONE. Waiting for the owner to approve
the plan and answer the 3 questions below before Phase 1 starts.

## Done

- Repo mapped; differences from the brief recorded in `docs/SPEC.md` §1.
- Docs: `docs/SPEC.md`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, this file.
- Tooling: Vitest + RTL + jsdom (`vite.config.ts`, `src/test/setup.ts`),
  Playwright + axe (`playwright.config.ts`, `e2e/smoke.spec.ts`), ESLint 9
  (`eslint.config.js`), Prettier (`.prettierrc.json`). Scripts in `package.json`.
- Starter tests on existing code: `src/features/lane/parser.test.ts`,
  `src/lib/storage.test.ts`, `src/components/MoodPicker.test.tsx`.
- Lint fixes: removed two `autoFocus` props (`src/routes/Onboarding.tsx`,
  `src/routes/caretaker/Profiles.tsx`).
- Outside the repo, in `../.claude/`: agents `scout`, `test-writer`,
  `a11y-checker`, `reviewer`; Stop hook `hooks/stop-verify.mjs` wired in
  `settings.json`. Root `../CLAUDE.md` imports `v2/CLAUDE.md`.
- Baseline, all green: typecheck, lint, 12 unit tests, build, 4 e2e tests
  (2 iPad sizes, landing page has zero serious/critical axe violations).

## Phase plan and risks

1. Data layer + privacy. Risk: migrating real data on the owner's device.
   Mitigation: old-shape fixtures, copy-then-verify, keep localStorage until
   verified, automatic plain backup download offered before migrating.
   Risk: a 4-6 digit PIN is weak as an encryption key; offer a passphrase and
   say so honestly. Risk: no PIN reset is possible; recovery is the backup file.
2. AI provider. Risk: request shapes for structured output, effort, and
   caching may differ from what we expect; verify once against the docs.
   Risk: the cached prefix may be under Haiku's minimum; measure and pad
   with stable guidance if needed.
3. Lane engine. Risk: safety keywords over-trigger ("I fell in love");
   tune with fixtures and a mild/high split. Risk: SRT timing inside short
   visits; carry state across visits.
4. Patient UI. Risk: 888-line `CheckIn.tsx` is replaced, not patched; build
   new screens beside it, switch the route, then delete the old file.
   Risk: voice input support differs by browser; always keep buttons + typing.
5. Caretaker area. Largest phase; may need two sessions (5a builder/people/
   prompts/settings/onboarding, 5b history/trends/report/sharing).
6. PWA/offline/performance. Risk: service worker caching stale builds on
   Pages; use versioned precache + update prompt for the caretaker only.
7. Deploy. Risk: `base` for `/keepsake/` vs local file use; branch is
   `master`, the brief says `main`.
8. Business docs. Risk: overclaiming; cost model must use measured tokens.
9. Final review and README.

## Decisions + why

- Remove Supabase cloud backup: it sends life-story data off the device and
  conflicts with the strict CSP and "data stays on the device". (Needs owner OK.)
- Remove the YouTube iframe from visits: third-party network + tracking
  surface. Songs become title/artist + a link only the caretaker opens.
- Replace recharts with hand-rolled SVG: cuts roughly 100 kB gzipped.
- 4 moods replace 5; old values kept as `legacyMood` so nothing is lost.
- Keep multi-profile and "Lane noticed" (existing value, lossless migration).
- Scripted theme lines stay only as the safe fallback when AI is unavailable.
- Encryption key lives in memory only, so the caretaker unlocks to start a
  visit, then hands the tablet over. A page reload asks for the PIN again.
- `.claude/` stays in the parent folder because sessions start there; it is
  not in git. `v2/CLAUDE.md` is the committed copy of the working notes.
- Existing code was not mass-reformatted with Prettier; new and rewritten
  files follow it. Avoids a huge noisy diff on files about to be replaced.
- Stop hook gives up after 3 blocked stops in a row so it can never trap a
  session; it prints a clear "build is RED" warning when it does.

## Open issues

- QUESTION 1: OK to remove the Supabase cloud backup/account feature?
- QUESTION 2: Deploy branch: keep `master`, or rename to `main`?
- QUESTION 3: Patient font: add Nunito (rounded, bundled locally) and drop
  the unused Inter and Fraunces packages? Net download gets smaller.
- Bug found: `isDayBefore` in `src/lib/dates.ts` compares exactly 24 hours,
  so a streak breaks on daylight-saving days. Fix in Phase 1.
- Existing copy to soften later: "evidence-based dementia-care communication"
  and "validation therapy" (`src/features/lane/prompt.ts`, `src/data/themes.ts`,
  `README.md`); "good medicine" joke line in `src/data/themes.ts`.
- `npm audit`: 21 findings. 19 are in dev tooling; 2 moderate are in
  `react-router` (a shipped dependency, safe `npm audit fix` available). Apply
  that non-breaking fix at the start of Phase 1. Never use `--force`.
- The new subagents and Stop hook load on the next session start (or after
  opening `/hooks` once).

## Exact next step

After approval: start Phase 1. Read `docs/SPEC.md` §1-2 and
`docs/ARCHITECTURE.md` §4. Ask before adding `zod` and `idb` only if either is
over ~30 kB gzipped (zod may be; check the size first and consider
`zod/mini`). Then create `src/data/schemas.ts` and old-shape fixtures taken
from `src/types.ts` and `src/lib/storage.ts`.
