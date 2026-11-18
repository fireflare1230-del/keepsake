# Keepsake rebuild progress

## Summary for Aven (read this first)

**Where things stand.** Phases 1, 2, and 3 are built, tested, and committed
locally, plus a Phase 9 review of that work with its fixes. Nothing was
pushed or deployed. Phases 4-8 were not started, as you asked.

**What works now (as tested code, not yet on screen).**
- Encrypted storage: once a PIN is set, the life story, visits, notes,
  photos, and API key are locked on the device. Backups, plain exports,
  restore, and "delete everything" all work.
- Safe move of your existing data from the old app, checked record by record,
  with the old copy kept until the new screens say it is safe to remove.
- The AI connection: talks to Anthropic with your key, caches the long
  prompt so turns are cheap, retries politely, and never shows the person an
  error.
- Lane's brain: a word check that spots emergencies before the AI is asked,
  the visit flow, the practice-question engine, Lane's written rules, a
  last check on every reply, and a caretaker summary after each visit.

**Important: the app you can open today has NOT changed in behavior.** Its
screens still use the old storage. The new parts plug in when Phases 4-5
rebuild the screens. The only visible changes: no cloud backup, songs are a
link instead of an embedded video, and gentler wording on the landing page.

**What to test yourself.** `npm run verify` and `npm run e2e` (both pass).
Open the app and click around: it should behave as before. When Phase 5 adds
the "test key" button, try your real key once and watch the dev cost panel
(bottom left, dev mode only) show "cache read" tokens from the second turn.

**Decisions for you to review** are listed below (numbered).

**What's left:** Phase 4 visit screens, Phase 5 caretaker area, Phase 6
offline/PWA, Phase 7 deploy, Phase 8 business docs. See `docs/SPEC.md` §5-7.

## Current phase

Phases 1-3 done, Phase 9 review of them done. STOPPED as instructed. Next
session starts Phase 4.

## Done

- Phase 1, `src/data/` (front door `src/data/index.ts`): zod schemas with
  `schemaVersion`; PBKDF2 (600k) + AES-GCM vault, key in memory only;
  `KeepsakeStore`; IndexedDB + memory adapters; lossless legacy migration
  with read-back verification (`migrations/`); backups (`backup.ts`);
  build-time CSP (`vite.config.ts`, checked by `e2e/csp.built.spec.ts`).
  Removed Supabase and the YouTube iframe. Fixed the daylight-saving streak bug.
- Phase 2, `src/ai/` (front door `src/ai/index.ts`): `AiProvider`,
  `DirectBrowserProvider`, `ProxyProvider` stub, retries, `AiError` with
  caretaker wording, LaneTurn/VisitSummary schemas, cost accounting, dev
  cost panel `src/ui/dev/CostPanel.tsx`. API facts: `docs/ARCHITECTURE.md` §5.
- Phase 3, `src/lane/` (front door `src/lane/index.ts`, no React):
  `safety.ts`, `machine.ts`, `srt.ts`, `systemPrompt.ts`, `outputGuard.ts`,
  `scripts.ts`, `session.ts` (`LaneSession`), `summary.ts`; 10 conversation
  fixtures in `src/lane/fixtures/`.
- Phase 9 review (two reviewers + me). Fixed: 19 emergency phrases the word
  check missed and 5 false alarms; stop requests swallowed by upset words;
  Lane talking beside the emergency panel; a race that delayed the panel; the
  guard trusting a caretaker note that said "never say she died"; migration
  deleting the old copy when the browser keeps nothing; the person's name and
  the old PIN hash left unencrypted; a half-saved restore; silent gaps in the
  "lossless" migration and in backups; slow-reply waits; overclaiming copy in
  `README.md`, `src/routes/Landing.tsx`, `RESEARCH_AND_CONVERSATION_GUIDE.md`.
- Tests: 854 unit tests, 6 e2e (2 iPad sizes + built-site CSP). All green.

## Decisions + why

- Key lives in memory only: the caretaker unlocks, then hands over the
  tablet; a reload asks again. No PIN reset; recovery is a backup file, and
  "delete everything" works while locked. PIN minimum is 4 characters.
- Old-app data starts unencrypted (as it was), then is encrypted the first
  time the old PIN is typed (`claimLegacyPin`); a hash cannot become a key.
- Migration refuses to run on a memory-only store and marks itself done only
  after the copy is verified. Its stored record holds counts only.
- The machine, not the AI, decides practice, wind-down, and stopping. High
  distress pauses Lane with only the panel showing. The AI's flag is a backup.
- The word check leans toward caution; it never lets "no"/"not" or a
  memory-sounding phrase cancel an emergency rule.
- Data/Lane tests run in Node (`// @vitest-environment node`).

## Decisions for Aven to review

1. Today's screens are NOT encrypted yet (see summary). Wiring waits for
   Phases 4-5 instead of patching the 888-line visit screen Phase 4 replaces.
2. Supabase cloud backup removed (your Question 1); data stays on the device.
3. Branch stays `master` (Question 2). Nothing pushed.
4. Fonts (Question 3): removed unused Inter and Fraunces only; Nunito not added.
5. `zod` costs about 29 kB gzipped once screens use it (just under the rule).
   `zod/mini` would save about 20 kB but needs the schemas rewritten.
6. `npm audit`: safe fixes applied; 2 moderate `react-router-dom` issues need
   a major upgrade (`--force`), left alone.
7. The AI code has never called the real API (no key here; tests mock it).
8. A declined summary falls back to Keepsake's own simple summary, not
   Anthropic's beta "fallback model" feature. Lane low effort, summaries medium.
9. A chat turn retries once with a 20 s limit (the spec said up to 3 retries)
   so the person never waits minutes. Summaries keep 3 retries.
10. If the AI is unreachable (no key, offline twice), the visit ends with a
    gentle scripted goodbye instead of repeating one line. Practice and the
    safety check still work offline. Phase 4 could add a fuller scripted mode
    from the old themes (`src/data/themes.ts`).
11. A caretaker's "how to respond" note can allow saying someone who died
    "is at work", but Lane is never allowed to announce a death bluntly.

## Open issues

- The word check and output guard are pattern lists: they catch plain
  phrasings, not every possible one. Add any phrase you hear in real use to
  `src/lane/safety.test.ts` first, then to `src/lane/safety.ts`.
- Old wording "validation therapy" remains in code comments only
  (`src/features/lane/`, `src/data/themes.ts`); those files go in Phase 4.

## Exact next step

Phase 4 (patient visit screens): read `docs/SPEC.md` §5. Build screens in
`src/patient/` on `LaneSession` from `src/lane`. When `update.panel` is set,
show only the panel (large "Get [caretaker]" + `tel:` link) until the
caretaker resumes. Start-up order for Phase 5 is in `src/data/index.ts`:
`openKeepsakeStore()` (warn if `persistent` is false) → `runLegacyMigration`
→ unlock or `claimLegacyPin` → offer `exportEncrypted` (has photos) and the
`legacyBackup` file → `finishLegacyMigration` (removes the old unencrypted
copy; do not skip it). Streaks still need a helper on `ProgressSchema`.
