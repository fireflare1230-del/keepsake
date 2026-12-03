# Keepsake rebuild spec

The single source of truth for what the rebuild must do. Read the section for
the phase you are on; you do not need the rest. Status lives in `PROGRESS.md`.
Older documents in this folder (`KEEPSAKE_PRD.md`, `KEEPSAKE_PDR_v1.x.md`) are
history only.

## 0. Product and honesty rules (apply to every phase)

Keepsake is a memory-companion web app for a person living with Alzheimer's
and their caretaker. It was built by a high school student from caring for
his grandfather ("Pawpaw", a veteran; a memory of making clay tanks together
is the heart of the story and belongs on the About page). The paying customer
is the caretaker (monthly subscription, later). Value: gentle memory
connection without quizzing, plus saving caretakers time. Relationship: the
caretaker dashboard, summaries, and reports.

Hard rules for all copy, docs, and demo text:

- Keepsake "helps, not heals". So far only its builder has tested it, with
  made-up test profiles; no family or patient has used it yet. Never say it serves patients, has users, is clinically
  proven, treats / slows / prevents Alzheimer's, improves memory, or diagnoses.
- Allowed framing: "a companion for sharing memories together", "designed
  using published caregiving and reminiscence research", "a general wellness
  and family connection tool, not a medical device".
- Lane is always openly an AI. Lane never claims to be human, never pretends to
  be a family member or someone who has died, never imitates a real voice.
- The repo is public. Sample data is a clearly fictional person ("Walt, 84,
  retired truck driver"). Real profiles exist only inside the app on the device.

Architecture decision (final): client-side, bring-your-own Anthropic key, every
AI call behind an `AiProvider` interface. No payments, accounts, or backend.

Definition of done for every phase: `tsc --noEmit` clean (strict), ESLint
clean, all Vitest tests pass, `vite build` succeeds; new logic has unit tests;
touched UI flows have an RTL or Playwright test; no console errors on the
happy path; no secrets or real personal data committed; copy obeys the rules
above.

## 1. Where the existing app differs from the target (adaptations)

| Area | Existing v2.1 | Target |
| --- | --- | --- |
| Mood | 5 faces, stored as 1-5 | 4 cards: Happy, Calm, Tired, Worried. Migrate 5,4→happy 3→calm 2→tired 1→worried and keep the old number as `legacyMood` |
| Profiles | Several profiles, one active | Keep multi-profile in the data layer; UI centers on the active one |
| Storage | localStorage (`keepsake:*`), photos in IndexedDB `keepsake-photos` | IndexedDB behind a storage adapter, encrypted at rest |
| PIN | Optional, unsalted SHA-256 (FNV fallback), flag in sessionStorage | PIN or passphrase, PBKDF2, also derives the encryption key |
| Cloud | Optional Supabase account + backup (`src/lib/cloud.ts`) | Removed. Backup is a local file |
| Music | YouTube iframe inside the visit | Title/artist + optional link only the caretaker opens. No iframes |
| Charts | recharts | Hand-rolled SVG |
| Lane | 3-5 turn talk step, 12 scripted themes when no key, JSON `{message, suggestions}` | State machine + LaneTurn schema (Phase 3). Scripted lines survive only as the safe fallback when AI is unavailable |
| SRT | `factsToReinforce: string[]`, one restated per visit | `SRTTarget` with cue + answer; old facts migrate to inactive targets needing a cue |
| "Lane noticed" | Caretaker-approved learned facts | Keep (not in the original brief, but it is existing value) |
| Streaks | Shown to the person on the done screen | Caretaker view only |
| Voice | rate 0.95, pitch 1.02, one-shot recognition | rate 0.85-0.9, pitch 1.0, tap-to-start/stop with confirm |
| Models | `claude-haiku-4-5-20251001`, `claude-sonnet-5`, `claude-opus-4-8` | Lane `claude-haiku-5-5`, summaries `claude-sonnet-5-5` (verify in Phase 2) |
| Nav | No bottom nav. Routes `#/`, `#/welcome`, `#/visit`, `#/care/*` | Same HashRouter routes, rebuilt screens |
| PWA | Hand-written `public/sw.js` + manifest | vite-plugin-pwa |
| Deploy | `gh-pages -d dist` from branch `master`, `base: './'` | GitHub Actions to Pages |

## 2. Phase 1: data layer, schema versioning, privacy

- `src/data/`: zod schemas for PatientProfile, LifeStoryEntry, Person,
  MemoryPrompt (photo/music/object/smell), Visit, SRTTarget, SRTAttempt,
  DistressEvent, CaretakerNote, AppSettings. Every stored record has
  `schemaVersion`.
- Storage adapter interface with an IndexedDB implementation (small `idb`
  wrapper) for profile/visits/photos, and a migration runner that upgrades the
  existing localStorage data losslessly (tests use fixtures of the old shape).
- Encryption at rest: AES-GCM via WebCrypto, key derived from the caretaker
  PIN/passphrase (PBKDF2, at least 310,000 iterations, random salt). Encrypt
  life story, visits, notes, and the API key. Be honest in the UI: this guards
  against casual access on a shared device, not malware or a compromised browser.
- Export/import: one-click encrypted backup file + plain JSON export; "Delete
  everything" with typed confirmation.
- Data minimization: no analytics, no third-party scripts, no remote fonts.
  Strict Content-Security-Policy meta tag (connect-src only api.anthropic.com).
- Done when: migration tests pass on old fixtures, encryption round-trip tests
  pass, export/import/delete tested.

## 3. Phase 2: AI provider layer

- `AiProvider`: `chatTurn(ctx) → LaneTurn`, `summarizeVisit(visit) →
  VisitSummary`, `testKey()`. `DirectBrowserProvider` (fetch to `/v1/messages`,
  `anthropic-version` header, `anthropic-dangerous-direct-browser-access: true`).
  Stub `ProxyProvider` that throws "not configured".
- Defaults (caretaker can change): Lane = `claude-haiku-5-5` with low effort;
  summaries = `claude-sonnet-5-5`. Verify model IDs and the exact
  structured-output, effort, and prompt-caching request shapes against
  Anthropic's docs ONCE before coding; record in ARCHITECTURE.md; do not re-fetch.
- Structured outputs (JSON schema) for LaneTurn and VisitSummary, validated
  with zod anyway. Schema failure: retry once, then a safe canned Lane message.
- Prompt caching: stable Lane system prompt + profile/life-story block first
  with `cache_control` (must exceed the model's minimum cacheable prefix).
  Conversation is append-only within a visit. Dev-only cost panel logs
  cache-read / cache-creation tokens and estimated cost.
- Context trimming: only this visit's turns plus at most 5 short summaries of
  earlier visits, never old raw transcripts. Cap at ~40 turns; summarize early turns.
- Errors: 401 (bad key), 429/529 (exponential backoff with jitter, max 3),
  offline, timeouts → calm, non-technical UI. The person never sees an error
  code; Lane says something like "Let's take a little breather" and the
  caretaker sees the detail.
- Streaming optional (buffer and reveal on completion with a typing indicator).
- Done when: provider tests with mocked fetch cover success, schema retry, 401,
  429 backoff, offline; the cost panel shows token use.

## 4. Phase 3: Lane conversation engine (`src/lane/`)

Typed state machine: `greeting → mood-acknowledge → reminiscence | srt-practice
→ winding-down → goodbye`, plus `distress` reachable from anywhere.

A. System prompt: versioned TS template in `src/lane/systemPrompt.ts`, with the
"why" of each rule written inside it. It must encode:

- Identity: "You are Lane, a warm AI companion inside the Keepsake app. You are
  an AI. If asked, say so kindly and simply. Never claim to be a person, family
  member, or someone who has died."
- Style: one idea per message, short sentences (aim ≤15 words, ≤3 sentences),
  one question at a time, warm and adult (never childish), slow pacing, praise
  any response, no corrections, no arguing.
- Never quiz: no "Do you remember...?", no testing questions, no "What
  year...?". Prefer invitations ("I'd love to hear about..."), sensory anchors
  (smells, sounds, textures, like the feel of clay), either/or and yes/no choices.
- Favor early-life and long-held memories; use the preferred name.
- Topics-to-avoid are absolute: steer away without saying the topic is avoided.
- Deceased loved ones: if asked for someone who has died, do not announce the
  death bluntly and do not say they are alive or coming. Validate the feeling
  and invite memories ("You're thinking about Ruth. Tell me about her."). The
  caretaker can set a per-person preferred response.
- Confusion about time/place or repeated questions: answer gently each time as
  if new; never say "you already asked".
- Distress (fear, pain, escalating sadness, wanting to go "home", danger,
  self-harm, a fall, a medical emergency): set the distress level, reply
  briefly and calmly, suggest getting the caretaker. Never medical advice.
- Output only the JSON schema below.

B. LaneTurn:

```
{ "message": string (≤280 chars),
  "quickReplies": string[3..4] (each ≤40 chars; at least one easy yes/no or
                  feeling option, plus "I'd like to stop"),
  "track": "reminiscence" | "srt" | "closing",
  "memoryTopic": string | null,
  "distress": { "level": "none" | "mild" | "high", "reason": string | null },
  "engagementSignal": 1..5,
  "srt": { "targetId": string, "phase": "cue" | "model" | "recall",
           "expected": string } | null }
```

C. Deterministic safety layer (code): a local keyword/regex screen on the
person's text (fall, hurt, can't breathe, chest pain, help me, kill/die, lost,
scared, ...) runs BEFORE the API call. High match: show a large "Get
[caretaker name]" panel with a `tel:` link and a calm message, log a
DistressEvent, pause Lane. The prompt's distress flag is the second net.
Unit-test both.

D. SRT engine (`src/lane/srt.ts`, pure functions, fully tested):

- One active SRTTarget at a time, chosen by the caretaker, with a cue question
  and a single answer (e.g. "My helper's name is Jamie").
- Errorless learning: present the answer first, ask the cue soon after. Wrong
  or "I don't know": kindly give the answer at once, have them repeat it, drop
  back to the last successful interval. Never say "wrong" or "no".
- Within a visit: expanding intervals woven between reminiscence turns, about
  0s then 1, 2, 4, 8, 16 minutes (turn timestamps; carry state forward if the
  visit ends early).
- Across visits: start each visit with the cue. "Learned" after a correct
  first-try recall at the start of 3 consecutive visits (configurable). The
  caretaker UI labels this a design heuristic based on SRT studies, not a
  clinical claim.
- SRT never runs when mood is Worried or distress is not "none".

E. Visit end: summary call returns VisitSummary { highlights[≤3], moodArc,
topicsThatSparkedJoy[], topicsToRevisit[], distressNotes[], srtProgress,
engagement 1..5, suggestedNextPrompt } in plain caregiver language.

Done when: state machine tests, SRT tests (success, failure → fallback
interval, learned after 3), safety-screen tests, and a prompt snapshot test
pass; 10 scripted conversation fixtures run through a mocked provider without
crashes, including: asks for a deceased spouse, repeats the same question 4
times, "I want to go home", "I fell", "are you a real person?", one-word
answers, goes off-topic.

## 5. Phase 4: patient experience UI (tablet-first)

- One task per screen. No hidden menus, swipes, hovers, or long-presses. Every
  action is a big visible button. Primary buttons ≥72px tall; all targets
  ≥48px with ≥12px spacing.
- Text: body ≥22px, headings ≥30px, rounded sans-serif bundled locally, line
  length ≤60 characters, no italics or ALL CAPS, line height 1.5. Contrast
  ≥7:1 where possible (minimum 4.5:1). Never blue alone: color + icon + label.
- No timeouts or auto-advance anywhere in the patient flow. Controls never
  move between screens. Persistent "I'd like to stop" and "Get [caretaker]"
  buttons in the same spot every time.
- Chat: rounded message bubbles, gentle pop-in (respect
  prefers-reduced-motion), Lane's latest message large, quick replies as big
  pills, typing indicator during waits, only the last ~4 messages shown.
- MoodPicker: 4 large emoji cards with words. Worried/Tired → softer, shorter
  visit, no SRT.
- Voice out: SpeechSynthesis, rate 0.85-0.9, pitch 1.0. Auto-pick the warmest
  local voice from a ranked list (natural/enhanced English voices first).
  Caretaker can preview and choose. Speak each Lane message once; big "Say it
  again" button.
- Voice in: feature-detect `SpeechRecognition || webkitSpeechRecognition`.
  Large "Talk" button only if supported and online; tap to start, tap to stop,
  live transcript, the person confirms before sending. Quick replies and
  typing always stay. Caretaker settings explain it needs internet and works
  best in Safari/Chrome.
- Celebrate participation (warm message, small animation), never scores.
  Streaks are caretaker-only.
- Done when: Playwright e2e for check-in → mood → 3 turns → stop → summary
  passes at 1024×768 and 820×1180; axe reports zero serious/critical.

## 6. Phase 5: caretaker area

- PIN/passphrase gate (also unlocks encryption); session ends on tab close; no
  lockouts that strand the caretaker; recovery path = the backup file.
- Life Story Builder: guided sections (childhood, hometown, work/military
  service, family, music, places, hobbies), each with an optional photo
  (stored locally, resized to ≤1600px, EXIF stripped) and a "how to talk about
  it" note. Autosave on every change. Progress meter.
- Memory Prompts: photo, song (title/artist + optional link opened only by the
  caretaker), object, smell/taste. "Today, start with this photo."
- People: name, relationship, alive/deceased, preferred way to talk about them.
- Topics to avoid; SRT target setup (cue, answer, why it matters).
- Visit History + Trends: per-visit summary cards; simple SVG charts (mood
  over time, engagement over time, time of day, topics that sparked joy).
  Gentle pattern flags, no medical language.
- Distress log with timestamps and what Lane did.
- "Doctor/Family Report": printable one-page view of the last 30 days, with a
  disclaimer that it is a family log, not a medical assessment.
- Family sharing (client-side): export a read-only "family update" file or
  printable summary. Real sync is future work.
- Settings: API key + "Test key" + plain warning that the key is stored on
  this device; model choices; voice; text size; caretaker name/phone; data
  export/delete; About page (honest framing + the clay-tanks story).
- First-run onboarding: key → person's name → 3 life-story facts → first
  visit, under 10 minutes. "Try the demo" loads the fictional sample profile
  (still needs a key to chat; say so clearly).
- Done when: RTL tests for builder autosave, trends with 0/1/many visits,
  report print-view snapshot, onboarding e2e, axe clean.

## 7. Phases 6-9

- Phase 6 (PWA, offline, performance): vite-plugin-pwa manifest + service
  worker for the app shell. Offline: caretaker area and history work; Lane
  shows "Lane needs the internet to chat. Let's look at your photos instead."
  with a photo memory book. Code-split caretaker area and charts. Lighthouse
  performance/accessibility/best-practices ≥90 (mid tablet); patient-flow
  initial JS ≤200 kB gzipped. Done: Lighthouse report in docs/, offline e2e passes.
- Phase 7 (deploy): GitHub Actions on push → install, typecheck, lint, unit,
  e2e (Chromium + WebKit), build, deploy to Pages with the right `base` for
  `/keepsake/`. Keep HashRouter. Ask before pushing. Done: workflow valid and a
  local `vite preview` smoke test passes.
- Phase 8 (business seams, docs + light UI only): ARCHITECTURE.md "Path to
  subscription" (serverless proxy holding the key, per-user auth and spend
  caps, Stripe billing to the caretaker, encrypted sync, new privacy
  obligations, per-user monthly cost model from real token counts at ~1
  visit/day). `docs/BUSINESS.md` mapping features to the 9 Business Model
  Canvas blocks, ads considered and rejected, short competitor comparison
  (ElliQ, Living Memory Home, KindredMind) and realistic differentiators (no
  hardware, no quizzing, on-device privacy, built for the pair).
  `docs/PITCH_NOTES.md`: one plain-English page for SHINE judges. No payment code.
- Phase 9 (final review): `reviewer` on the full diff, `a11y-checker` on all
  routes, fix real issues. Grep copy for banned claims (treat, cure, heal,
  slow, prevent, improve memory, clinically, patients we serve, proven).
  Update README. Final PROGRESS.md with "Known limitations / future work" and
  "How to test this with a real person" checklist.

## 8. Acceptance checklist (whole build)

- A caretaker can set up a profile in under 10 minutes, start a visit, hand
  over the tablet, and the person can finish a gentle 5-10 minute conversation
  with only big buttons or voice: no dead ends, no errors shown, no timeouts.
- Lane never quizzes, corrects, argues, claims to be human, or impersonates
  anyone; avoids listed topics; handles deceased-person questions and
  repetition gracefully; escalates distress to the caretaker.
- SRT practices one target with errorless, expanding intervals and is skipped
  when the person is worried or distressed.
- The caretaker sees summaries, trends, distress events, and a printable report.
- Data stays on the device, encrypted at rest, exportable and deletable.
- Typical API cost per visit is visible in dev and low (Haiku + caching).
- All copy is honest: "helps, not heals".
