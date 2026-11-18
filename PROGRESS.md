# Keepsake rebuild progress

## Current phase

Phases 1, 2, and 3 are DONE and committed. Phase 9 review of that work is
next, then stop. Phases 4-8 are NOT started.

## Done

Phase 0: specs, tooling, guardrails (`docs/SPEC.md`, `docs/ARCHITECTURE.md`).

Phase 1, all in `src/data/` (import from `src/data/index.ts` only):

- `schemas.ts`: zod schemas for every record, each with `schemaVersion` (3).
- `crypto.ts`: PBKDF2-SHA256 (600,000 rounds, floor 310,000) → wraps a random
  AES-GCM data key. Key is memory-only and not extractable.
- `store.ts`: `KeepsakeStore`: validate, encrypt, save/get/list, photos,
  `importAll`, `exportAll`, `wipe`. States: none / locked / unlocked.
- `storage/`: `StorageAdapter` + IndexedDB (`idb`) and in-memory versions.
- `migrations/legacy.ts`: old localStorage shape → new records (pure).
- `migrations/legacyRunner.ts`: read → one atomic write → verify by reading
  back → roll back on any mismatch. Old data is left alone until
  `finishLegacyMigration`. `claimLegacyPin` turns the old PIN into the key.
- `migrations/legacySource.ts`: reads old photos, clears the old copy.
- `migrations/recordMigrations.ts`: step-by-step upgrades for future versions.
- `backup.ts`: encrypted backup (`.keepsake`), plain JSON export, restore
  (merge or replace, also reads old-app backups), `deleteEverything` (needs
  the typed phrase "delete everything").
- CSP: added at build time by `vite.config.ts` (`connect-src` is only
  `https://api.anthropic.com`). Checked by `e2e/csp.built.spec.ts` against
  the real build.
- Removed: Supabase cloud backup (`src/lib/cloud.ts`), YouTube iframe
  (`src/components/MusicEmbed.tsx` now shows a caretaker-only link), unused
  Inter/Fraunces fonts.
- Fixed: daylight-saving streak bug (`src/lib/dates.ts`).
- Tests: 216 unit tests (195 for the data layer), 6 e2e. All green.

Phase 2, all in `src/ai/` (import from `src/ai/index.ts` only):

- `types.ts`: `AiProvider` (`chatTurn`, `summarizeVisit`, `testKey`).
- `directBrowserProvider.ts`: browser → Anthropic with the caretaker's key;
  cached system prefix; structured output; one retry on an unusable reply.
- `http.ts`: the only `fetch`. Time-outs, backoff with jitter (max 3 retries).
- `errors.ts`: `AiError` with a plain-English caretaker message per cause.
- `laneTurn.ts`, `visitSummary.ts`: JSON schema for the AI + strict zod check.
- `messages.ts`: turns → API messages; `<app_note>` stage directions; trims
  long visits in steps. `usage.ts`: token and cost accounting.
- `index.ts`: `createAiProvider`, `safeChatTurn` (never throws; falls back to
  "Let's take a little breather"). `proxyProvider.ts`: "not configured" stub.
- `src/ui/dev/CostPanel.tsx`: dev-only token/cost panel (not in prod builds).
- API facts verified once and written in `docs/ARCHITECTURE.md` §5.

Phase 3, all in `src/lane/` (import from `src/lane/index.ts`; no React):

- `safety.ts`: word screen run before any AI call; high = pause + "Get
  [caretaker]" panel with `tel:` link; mild = comfort and no practice.
- `machine.ts`: pure state machine (greeting → mood → reminiscence/practice →
  winding-down → goodbye, distress from anywhere); visit length limits.
- `srt.ts`: practice engine (answer first, gaps 0s-16 min, drop back on a
  miss, "learned" after 3 first-try visits). `systemPrompt.ts`: Lane's rules
  with reasons (`LANE_PROMPT_VERSION`), profile block, per-turn app notes.
- `outputGuard.ts`: blocks replies that claim to be human, quiz, correct,
  name an avoided topic, mishandle a death, or give medical advice.
- `scripts.ts`: greeting + safe line per step. `session.ts`: `LaneSession`
  ties it together. `summary.ts`: caretaker summary with scripted fallback.
- 10 conversation fixtures (`src/lane/fixtures/`). Tests: 805 total, 6 e2e.

## Decisions + why

- The key lives in memory only: the caretaker unlocks, then hands over the
  tablet. A reload asks for the PIN again. No "forgot PIN" reset exists; the
  backup file is the recovery path, and "delete everything" works while locked.
- Migrated data starts unencrypted (it always was), then is encrypted in one
  step the first time the old PIN is typed, because a hash cannot become a key.
- Anything from old data that fits no record is kept inside the encrypted
  settings record (`legacy.unreadable`), never dropped.
- The migration record kept in plain "meta" holds counts only, no content.
- Plain exports never include the API key. Encrypted backups leave it out
  unless asked (`includeApiKey`).
- CSP allows `data:` fonts (the build inlines tiny font files) and inline
  styles (React), but scripts are same-origin only.
- Data-layer and Lane tests run in Node (`// @vitest-environment node`).
- The a11y e2e check runs with reduced motion, so a fade-in cannot make the
  contrast check fail by timing.

## Decisions for Aven to review

1. NOT WIRED YET: the screens you see still use the old `src/lib/storage.ts`
   (localStorage, no encryption). The new encrypted data layer is finished
   and tested but nothing on screen uses it until Phases 4-5 rebuild the
   screens. I did not rewire the old 888-line visit screen because Phase 4
   replaces it. So today's app is NOT yet encrypted.
2. Supabase cloud backup is removed (your Question 1). Conservative choice:
   data stays on the device. Say so if you want it back.
3. Branch stays `master` (Question 2). Nothing was pushed.
4. Fonts (Question 3): removed the two unused font packages only. Nunito was
   NOT added; decide in Phase 4.
5. `zod` adds about 29 kB gzipped once screens use the data layer (just under
   the 30 kB rule). `zod/mini` would save roughly 20 kB but needs the schema
   file rewritten. Kept full zod.
6. `npm audit`: safe fixes applied. 8 remain; 2 moderate ones are in
   `react-router-dom` and need a major-version jump (`--force`), so I left them.
7. The new AI code has NEVER called the real Anthropic API (tests mock it,
   and I had no key). The request shape follows the official docs, but the
   first real call needs you watching: add a key, press "test key" once
   Phase 5 wires it, and check the dev cost panel shows cache reads.
8. If the AI declines a summary (rare), Keepsake uses its own simple summary
   instead of Anthropic's optional "fallback model" feature (a beta header I
   could not test). Lane is on low effort, summaries on medium.
9. `summarizeVisit` takes a ready-made request (prompt + visit text) instead
   of a raw visit, so `src/ai/` never needs to know Lane's wording.

## Open issues

- Old copy to soften (Phase 4/5): "evidence-based dementia-care
  communication", "validation therapy" (`src/features/lane/prompt.ts`,
  `src/data/themes.ts`, `README.md`); "good medicine" line in `themes.ts`.
- `MemoryStorageAdapter` is the fallback when a browser blocks IndexedDB.
  The UI must warn that nothing will be saved (`persistent === false`).

## Exact next step

Phase 2: create `src/ai/` (`AiProvider`, `DirectBrowserProvider`,
`ProxyProvider` stub, retry/backoff, cost accounting). API request shapes are
already verified and written in `docs/ARCHITECTURE.md` §5: do not re-fetch.

Wiring notes for Phases 4-5 (start-up order is in `src/data/index.ts`):
`openKeepsakeStore()` → `runLegacyMigration(store)` → unlock or
`claimLegacyPin` → offer the `legacyBackup` download → `finishLegacyMigration`
(removes the old unencrypted copy; do not skip it). Streak updates need a
small helper on `ProgressSchema` (not written yet).
