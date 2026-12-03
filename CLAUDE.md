# Keepsake (v2) working notes

Memory-companion web app for a person living with Alzheimer's and their
caretaker. Being rebuilt in phases. Read `PROGRESS.md` first every session.
The spec is `docs/SPEC.md`: read only the section for the current phase.
Structure and reasons are in `docs/ARCHITECTURE.md`.

## Commands (run inside `v2/`)

- Install: `npm install`
- Dev server: `npm run dev`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint` (zero warnings allowed)
- One test file: `npx vitest run src/path/to/file.test.ts`
- All unit tests: `npm run test`
- E2E + accessibility: `npm run e2e` (a11y only: `npm run e2e -- --grep @a11y`)
- Build: `npm run build`
- Everything before a commit: `npm run verify` (typecheck, lint, test, build)
- Format: `npm run format`

## How we work

- Phases are in `PROGRESS.md`, in order. Each phase: short plan → implement →
  `npm run verify` (+ `npm run e2e` if UI changed) → update `PROGRESS.md` →
  one commit `phase N: <summary>` → `git push origin master` → stop with a
  5-line recap.
- GitHub is the source of truth (the owner works from two computers). Every
  session starts with `git pull` in `v2/` and ends with every green commit
  pushed. Never leave verified work only on one machine.
- `PROGRESS.md` stays under 120 lines: Current phase; Done (with file paths);
  Decisions + why; Open issues; Exact next step. Overwrite stale content.
- Ask the owner before: adding a runtime dependency over ~30 kB gzipped,
  deleting user-data migrations, changing the deploy target, or pushing to
  the remote. Dev dependencies, tests, builds, and local commits are fine.
- Talk to the owner in short, plain English (he is a high school student):
  one-line plan, brief updates, then a recap (what changed, commands run and
  whether they passed, what's next, anything he needs to do or test).
- Save tokens: don't re-read files already in context, use line ranges and
  grep for big files, never read `node_modules`, `dist`, or lockfiles, and
  batch edits to one pass per file.

## Subagents (in `../.claude/agents/`, at most 2 at a time)

- `scout` (haiku, read-only): find things; ≤15 bullets with file:line.
- `test-writer` (sonnet): Vitest + RTL tests for one named module.
- `a11y-checker` (sonnet, read-only + Bash): axe/Playwright violations list.
- `reviewer` (sonnet, read-only): diff vs `docs/SPEC.md`; correctness, safety,
  honesty-copy gaps only.

Brief each one fully (it cannot see the chat) and demand a short return
format. Keep architecture, the Lane prompt, the SRT engine, and safety logic
in the main session.

## Honesty rules (hard requirements for all copy and docs)

- Keepsake "helps, not heals". So far only its builder has tested it, with
  made-up test profiles; no family or patient has used it yet. Never write that it serves patients, has users, is
  clinically proven, treats / slows / prevents Alzheimer's, improves memory,
  or diagnoses anything.
- Allowed: "a companion for sharing memories together", "designed using
  published caregiving and reminiscence research", "built around the advice
  dementia care guides give families" (plainer, for the public site), "a
  general wellness and family connection tool, not a medical device".
- Lane is always openly an AI: never human, never a family member, never
  someone who has died, never an imitation of a real voice.
- Public repo: sample data is the fictional "Walt, 84, retired truck driver".
  Never commit real family details, API keys, or real profiles.

## Conventions

- TypeScript strict. No `any` without a comment explaining why.
- Prettier style: no semicolons, single quotes, 100 columns.
- Tests sit next to the code (`foo.ts` → `foo.test.ts`). Query by role and
  label. Mock `fetch`; never call the real API in tests.
- Only `src/ai/` may call `fetch`. Only `src/data/` may touch IndexedDB or
  localStorage. `src/lane/` never imports React.
- Patient screens: body text ≥22px, headings ≥30px, primary buttons ≥72px,
  targets ≥48px with 12px gaps, no italics or ALL CAPS, no hover/swipe/
  long-press, no timeouts or auto-advance, respect prefers-reduced-motion.
- The person never sees an error code. Calm words for them, detail for the
  caretaker.
- Wording is gentle and adult. Say "the person" or their name, not "patient",
  in anything a user reads.

## Gotchas

- Start Claude Code from the parent `Keepsake/` folder: `.claude/` (agents,
  Stop hook) lives there, outside this git repo. The git repo is `v2/` only.
- Windows + OneDrive folder. Source files use CRLF, so use the Edit tool
  rather than scripted string replaces.
- The Stop hook runs typecheck + unit tests and blocks the turn (exit 2) if
  they fail. It skips when nothing changed since the last green run.
- Branch is `master`. The live site is the `gh-pages` branch
  (fireflare1230-del.github.io/keepsake/). `vite.config.ts` uses `base: './'`.
- E2E uses port 5199 and Chromium only for now (WebKit arrives in Phase 7).
- ESLint 9 flat config (`eslint.config.js`); `@eslint/js` must stay on v9.
- `npm audit` reports issues, mostly in dev tooling. Plain `npm audit fix` is
  fine; never run `npm audit fix --force` (it jumps major versions).
