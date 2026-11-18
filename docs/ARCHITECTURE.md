# Keepsake architecture

How the app is put together, and how it is meant to grow. Feature
requirements are in `SPEC.md`; this file is about structure and reasons.

## 1. Shape of the app

- Vite + React 18 + TypeScript (strict) + Tailwind v3. HashRouter, so it runs
  from GitHub Pages (`/keepsake/`) with no server rules.
- 100% client-side. The only network destination is `api.anthropic.com`,
  called straight from the browser with the caretaker's own API key.
- Two audiences, two bundles: the patient visit (`#/visit`, must stay small
  and calm) and the caretaker area (`#/care/*`, lazy-loaded).

## 2. Where it is today (v2.1, before the rebuild)

| Concern | File | Notes |
| --- | --- | --- |
| Routes | `src/App.tsx` | `#/`, `#/welcome`, `#/visit`, `#/care/*` |
| Types | `src/types.ts` | Profile, Visit, Settings, LearnedFact, ProfileProgress |
| Storage | `src/lib/storage.ts` | localStorage keys `keepsake:*`, schema version 2 |
| Photos | `src/lib/photos.ts` | IndexedDB `keepsake-photos`, 1280px JPEG |
| PIN | `src/lib/pin.ts` | Unsalted SHA-256, `keepsake:unlocked` in sessionStorage |
| AI call | `src/features/lane/apiClient.ts` | One `fetch` to `/v1/messages` |
| Lane | `src/features/lane/{prompt,parser,conversation}.ts` | Prompted JSON, scripted fallback |
| Visit UI | `src/routes/CheckIn.tsx` | 888 lines: hello, mood, talk, moment, family, done |
| Cloud | `src/lib/cloud.ts` | Optional Supabase backup. To be removed |
| Offline | `public/sw.js` | Hand-written network-first cache |

Baseline bundle (gzipped): patient entry 90 kB JS + 26 kB CSS; caretaker chunk
123 kB (mostly recharts); Supabase chunk 56 kB.

## 3. Target layout

```
src/
  data/       zod schemas, StorageAdapter, IndexedDB store, migrations,
              crypto (PBKDF2 + AES-GCM), backup/export/delete
  ai/         AiProvider interface, DirectBrowserProvider, ProxyProvider stub,
              retry/backoff, token + cost accounting
  lane/       systemPrompt, state machine, SRT engine, safety screen,
              conversation fixtures
  patient/    visit screens (one task per screen)
  caretaker/  dashboard, life story builder, trends, report, settings
  ui/         shared big-button components, tokens
  lib/        speech, dates, small helpers
```

Dependency rule: `patient/` and `caretaker/` may import `lane/`, `ai/`,
`data/`, `ui/`. `lane/` never imports React. `data/` imports nothing above it.
Only `ai/` may call `fetch`. Only `data/` may touch IndexedDB or localStorage.

## 4. Data and privacy

- Records are validated with zod on the way in and out; every stored record
  carries `schemaVersion`. A migration runner upgrades old data step by step,
  starting from today's localStorage shape, and never deletes the source until
  the new copy is verified.
- Encryption at rest: the caretaker's PIN or passphrase goes through PBKDF2
  (SHA-256, at least 310,000 iterations, random 16-byte salt) to an AES-GCM
  key. The key lives in memory only; closing the tab forgets it. Life story,
  visits, notes, and the API key are stored as ciphertext.
- What this does and does not protect: it stops someone casually opening the
  browser on a shared tablet from reading the life story. It does not protect
  against malware, a malicious browser extension, or someone who watches the
  PIN being typed. A 4-6 digit PIN can be guessed by a determined attacker with
  a copy of the data; a passphrase is stronger. The UI says this plainly.
- Recovery: there is no "forgot PIN" reset, because the PIN is the key. The
  recovery path is the backup file. No lockouts.
- Because the key is needed to read the profile, a visit is started by the
  caretaker (who unlocks), then the tablet is handed over.
- No analytics, no third-party scripts or fonts, no iframes. A
  Content-Security-Policy meta tag limits `connect-src` to `api.anthropic.com`.

## 5. AI layer

```ts
interface AiProvider {
  chatTurn(ctx: ChatContext): Promise<LaneTurn>
  summarizeVisit(visit: Visit): Promise<VisitSummary>
  testKey(): Promise<{ ok: boolean; message: string }>
}
```

- `DirectBrowserProvider` (now): browser → `api.anthropic.com` with the
  caretaker's key and the `anthropic-dangerous-direct-browser-access` header.
- `ProxyProvider` (later): same interface, talks to our own server instead.
  Today it is a stub that throws "not configured".
- UI code only ever sees `AiProvider`, so swapping providers touches no screens.
- Cost controls: Haiku for chat, Sonnet for the one summary call, prompt
  caching on the stable prefix (system prompt + profile), append-only turns,
  at most 5 prior-visit summaries, ~40-turn cap.

### Anthropic API facts (verified 2026-11-16 against platform.claude.com docs)

Do not re-fetch these; change them only when a request actually fails.

- Endpoint: `POST https://api.anthropic.com/v1/messages`. Headers:
  `content-type: application/json`, `x-api-key: <key>`,
  `anthropic-version: 2026-10-21`,
  `anthropic-dangerous-direct-browser-access: true` (required for any call
  from a browser). No beta headers are used.
- Model IDs (no date suffix): Lane `claude-haiku-5-5`, summaries
  `claude-sonnet-5-5`.
- On API version `2026-10-21`, `temperature`, `top_p`, and `top_k` are
  rejected with a 400. Never send them.
- Thinking: both models think adaptively by default; we send no `thinking`
  field. Replies can start with `thinking` blocks, so read content blocks by
  `type`, never by position. Thinking counts toward `max_tokens`, so leave
  room. `thinking: disabled` is a 400 on Sonnet 5.5.
- Effort: `output_config: { effort: 'low' | 'medium' | 'high' | ... }`.
  Lane uses `low`; summaries use `medium`.
- Structured output: `output_config: { format: { type: 'json_schema',
  schema } }`. The JSON arrives in a `text` content block. Every object
  needs `additionalProperties: false` and all properties `required`
  (nullable fields use `anyOf` with `null`). NOT supported, and a 400 if
  sent: `minLength`, `maxLength`, `minimum`, `maximum`, `maxItems`,
  `minItems` above 1. Lengths are therefore stated in the prompt and
  enforced with zod on our side. Changing the schema drops the prompt cache.
- Prompt caching: `cache_control: { type: 'ephemeral' }` (5 minutes; a read
  renews it) on the last stable system block, plus the same field at the top
  level of the request to cache the growing conversation. Minimum cacheable
  prefix is 512 tokens on both models. Usage comes back as
  `usage.input_tokens`, `output_tokens`, `cache_creation_input_tokens`,
  `cache_read_input_tokens`.
- Prices per million tokens: Haiku 5.5 $0.10 in / $0.50 out (prompts up to
  100K tokens); Sonnet 5.5 $2 in / $10 out. Cache write 1.25x input. Cache
  read $0.01 (Haiku) and $0.10 (Sonnet).
- Errors are JSON `{ type: 'error', error: { type, message }, request_id }`.
  401 bad key (but a 401 whose message starts "CORS requests are not
  allowed" means the account cannot be used from a browser at all); 402
  billing; 403 permission; 404 unknown model; 400 bad request or a spend
  limit; 429 rate limit (`retry-after` header in seconds; a monthly spend-cap
  429 has no `retry-after`); 500, 504, 529 are temporary. Retry only 429,
  500, 504, 529, and network failures.
- A safety refusal is HTTP 200 with `stop_reason: 'refusal'`; the content may
  not match the schema. `stop_reason: 'max_tokens'` means cut-off JSON.
- Haiku 5.5 has no server-side refusal fallback. The optional Sonnet
  fallback (a beta header) is deliberately not used; see PROGRESS.md.

### How Keepsake uses it

- `src/ai/` knows the wire format and nothing about Lane's wording.
  `src/lane/` writes the prompts and hands `src/ai/` plain text.
- A chat request is: system block 1 (Lane's rules), system block 2 (the
  person's profile and earlier-visit summaries, with `cache_control`), then
  this visit's turns. The app's own stage directions ("the visit is
  starting", "offer the practice question now") travel inside the user turn
  in `<app_note>` tags; angle brackets are stripped from what the person
  says so their words can never pose as a note. This works on every model.
- Earlier turns are re-sent as plain text only (no thinking blocks), always
  serialized the same way, so the cached prefix stays byte-identical.
- Waiting: a chat turn times out after 20 s and retries once (the person is
  waiting; worst case about 40 s before a calm scripted line). Summaries and
  the key test use 90 s / 20 s with up to 3 retries. The time limit covers
  reading the reply body too, and a cancel stops the backoff wait at once.

## 6. Safety layers (in order)

1. Local keyword/regex screen on the person's words, before any network call.
   A high match pauses Lane and shows the "Get [caretaker]" panel.
2. The Lane system prompt (never quiz, never correct, topics to avoid,
   deceased loved ones, always an AI).
3. Structured output + zod validation: a reply that does not fit the schema is
   retried once, then replaced with a safe canned message.
4. The `distress` field in each LaneTurn, a second net behind step 1.
5. Errors never reach the person as codes; the caretaker sees the detail.

## 7. Future: server proxy and subscription (outline; detail in Phase 8)

A small serverless proxy (for example a Cloudflare Worker) would hold the
Anthropic key, check who the caller is, enforce per-user spend caps, and bill
the caretaker through Stripe. `ProxyProvider` replaces
`DirectBrowserProvider`; nothing else in the app changes. Once data leaves the
device, privacy duties change a great deal, which is why this build does not
do it.

## 8. Tooling

Vitest + React Testing Library (jsdom) for units and components; Playwright +
axe for end-to-end and accessibility at 1024×768 and 820×1180; ESLint
(typescript-eslint, jsx-a11y, react-hooks) and Prettier. A Stop hook
(`../.claude/hooks/stop-verify.mjs`) runs typecheck + unit tests so a Claude
Code turn cannot end on a red build.
