# Keepsake rebuild progress

## Summary for Aven (read this first)

**Dec 2:** AI-visit e2e tests, a live-site CSP fix (`src/zodSetup.ts`), plainer
landing copy, test-pass fixes (free-visit help + distress check, AI-visit
closing moment, autosave, current models, PIN keyboard). **Dec 1:** Phases 1-3 + their review are done and
pushed to GitHub. Phase 4 is partly done: with an AI key, `/visit` now runs on
the new Lane engine (`src/patient/LaneVisit.tsx`); without a key, the old
scripted visit still runs, so the no-signup demo keeps working. Phase 8's
pitch page is in `docs/PITCH_NOTES.md`. Home folder is now only
`Desktop/Projects/Keepsake`; other computers: `docs/NEW-LAPTOP.md`.

**Built and tested, not yet on screen:** encrypted storage + backups, the
checked move of old data, and the AI connection (cached, polite retries).
Lane's brain (safety word check, visit flow, practice engine, output guard,
summary) IS now on screen for AI visits.

**What changed on screen.** AI visits: one gentle chat, mood cards, a stop
button and a "Get [caretaker]" button always in the same spot, and the
engine's safety panel with a call link. Settings has a new "Who to call for
help" card. The caretaker screens still use the old storage;
`src/patient/bridge.ts` turns each new visit into the old format so the
dashboard, log, and streaks keep working. The bridge goes away in Phase 5.

**What to test yourself.** Add your key in Settings, then do one real visit
and tap "Get [your name]" once. The dev cost panel (bottom left, dev mode
only) should show "cache read" tokens from the second turn.

**Decisions for you to review** are numbered below. **What's left:** rest of
Phase 4 (photo moments + practice question on the new screen; practice needs
a caretaker cue-question editor, so it moves to Phase 5), Phase 5 caretaker area on the encrypted store, Phase 6
offline/PWA, Phase 7 CI deploy, rest of Phase 8 (BUSINESS.md). `docs/SPEC.md` §5-7.

## Current phase

Phase 4 in progress: AI visit screen built and tested (8 RTL tests + 3 e2e
tests on both iPad sizes, AI faked); never run against the real API.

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
- Phase 4 (part): `src/patient/LaneVisit.tsx` (+ test), `bridge.ts`,
  `legacyProfileForLane` in `data/migrations/legacy.ts`, route switch in
  `routes/CheckIn.tsx`, caretaker name/phone in Settings.
- Tests: 862 unit tests, 16 e2e (2 iPad sizes + built-site CSP).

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
- "Validation therapy" remains in old code comments only (replaced in Phase 4).

## Exact next step

Try one real AI visit with a key. Then photo moments on the new screen.
Phase 5 start-up order is in `src/data/index.ts`:
`openKeepsakeStore()` (warn if `persistent` is false) → `runLegacyMigration`
→ unlock or `claimLegacyPin` → offer `exportEncrypted` (has photos) and the
`legacyBackup` file → `finishLegacyMigration` (removes the old unencrypted
copy; do not skip it). Streaks still need a helper on `ProgressSchema`.
