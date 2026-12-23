# Lift fitness app: standing rules for every agent

The app is in `lift/` (Next.js 15 PWA). The spec is `PLAN.md` (this folder). Both are hand-built and valued.

## Project overview
Lift is a personal workout tracker in the style of Lyfta. It is an offline-first PWA: the user logs workouts, plans training by date on a This Week strip, builds splits and routines, tracks progress and goals, and can use optional AI helpers (coach, plan generator, workout import). Everything works without an AI key; AI features are opt-in and always have a rule-based fallback. The user trains a x-day split with a pool of exercises per muscle and no fixed gym weekdays, so planning is tied to dates, not weekdays.

## Technical details
- Framework: Next.js 15 (App Router), React 19, TypeScript, installable PWA.
- Styling: Tailwind CSS 4.
- Local data: Dexie (IndexedDB) is the source of truth, with an outbox that syncs to Supabase (auth and Postgres) when it is configured.
- AI: Anthropic SDK called only from server routes under `app/api/ai/`; prompts live in `lift/prompts/`.
- Charts and visuals: Recharts, react-body-highlighter.
- Push reminders: web-push.
- Tests: Vitest with Testing Library and fake-indexeddb for unit tests, Playwright (Chrome) for end-to-end tests.

## Styling details and rules
- White background, black accent, monochrome greys for everything else. No other accent colours (no green, no pink), no gradients, no heatmap on Progress. The one way to add a colour: the user asks for it and approves it in a mockup (`ui-mockup` skill); then add it as a token and record it here.
- Mirror Lyfta's layout and flow, never its branding or artwork.
- Never use emojis anywhere: not in UI text, not as graphics, not in code comments, commit messages or docs. Use icons (inline SVG or the existing icon components) for graphics.
- Keep new screens consistent with the existing ones: same spacing, rounded corners, type sizes and the existing `Collapsible` pattern for optional sections.
- The This Week strip uses round circle tiles, never rectangles.
- The History card on the exercise detail page shows only the last 3 sessions when opened.
- Layout is mobile first (about 390px wide) and must also work on desktop.

## Coding standards
- Use the latest stable versions of libraries and the idiomatic approach for them as of today. Check the current docs before using an API from memory.
- Keep it simple. Never overengineer: no extra abstractions, options or layers that the task does not need.
- Match the surrounding code: naming, comment density and idiom.
- Keep the README minimal and concise. Do not use emojis ever.

## Rule 1: the built app wins over PLAN.md
PLAN.md only ADDS features. Never delete, rename or rework an existing screen, route, export or behaviour because PLAN.md describes it differently. If they conflict, keep what exists and ask. PLAN.md is partly stale: read `.claude/plan-errata.md` first. Never edit PLAN.md.

## Rule 2: style
Mirror Lyfta's layout and flow, never its branding or artwork. White background, black accent, monochrome. No emojis in new UI text, no green or pink accents, no heatmap on Progress.

## Rule 3: tests are mandatory for every feature, bug fix or code change
After building or changing any feature, fixing any bug, or making any other code change, before reporting it done:
1. Write unit tests for new or changed logic in `lib/` (Vitest, next to the existing tests).
2. Write regression tests for every existing behaviour the change touches or could break.
3. Write a Playwright e2e test in `lift/e2e/` only when the change adds or alters a user flow (saving data, planning, syncing, login, AI features). It drives the real flow in the browser (Chrome) and covers every platform or variant the feature supports, for example TikTok and Instagram. A change to wording, spacing, labels or styling needs no new e2e: update the component tests and any existing e2e that references the changed text.
4. Locally, check only what changed: `node .claude/skills/lift-testing/scripts/verify.mjs --changed --no-e2e` (`tsc`, lint and the related unit tests). Do not run browser tests locally: they take too long. Still write and update the specs. The full unit suite with coverage and the full e2e suite run on GitHub (`.github/workflows/test.yml`). Run a single spec locally only when a GitHub failure cannot be understood from its logs. A change is done only when the GitHub run passes.
5. Always fix failing tests. Find the cause and fix the code or the test; never skip, delete, loosen or ignore a failing test to get a pass.
6. Report real results. Only call a change done when every test you ran passes. Never say a flow works without a passing e2e run for that flow. Until the GitHub run has passed, say the flow is not yet verified.
7. Before saying a task is done, state which tests you ran (unit, regression, e2e, `tsc`, lint) and the result of each. If any was not run, say so.
8. Keep unit test coverage at 90% or higher at all times on lines and statements, and never let branches or functions drop below their current floors (88% and 87%, set in `lift/vitest.config.ts`). The goal is 90% on all four: raise a floor whenever coverage allows, and set all four to 90 once reached. The GitHub run checks it (`npm run test:coverage`). A change that drops coverage below a threshold is not done: add tests until it is back above.
9. Update existing e2e specs when the text or layout they check changes on purpose. Never delete or loosen them.
10. Write integration tests in `lift/tests/integration/` (`*.itest.ts`) when a change's correctness depends on Supabase (data, schema, access rules or login). Run them against local Supabase only, never a hosted project, with `npm run test:integration`. If local Supabase can't run on this machine, say so: the GitHub run starts it and runs them, and the change is verified only when that passes.

## Commands (run from `lift/`)
`npm test` (vitest run), `npm run test:integration` (needs `npx supabase start` and Docker), `npx tsc --noEmit`, `npm run lint`, `npm run build`. Never run bare `vitest` (watch mode hangs) or `npm run dev`.

## Never run
`git clean`, `git reset`, `git checkout`, `git restore`, `git stash`, `rm -rf`. The tree has no remote, so these are unrecoverable.

## AI prompts
System prompts for the AI features live in `lift/prompts/*.md`, not inline in `lift/lib/ai/`. Each feature file keeps its `SYSTEM_PROMPT` export, built with `loadPrompt("name", { ...limits })` from `lift/prompts/load.ts`. Limits are `{{placeholders}}` in the `.md`. Edit the wording in the `.md` file.

When creating or updating any prompt `.md` file, always follow these guidelines:
1. Wrap each section in matching opening and closing XML tags, for example `<description>This is the description.</description>`.
2. Use multi-shot examples where relevant, covering edge cases as well as typical inputs.
3. Outline guardrails.
4. When there is a workflow, write it as numbered steps.

## Saving usage
The user's usage limits run out fast, so keep usage low:
- Do the work directly in the main conversation by default, including normal features and bug fixes. Start agents only for risky work (below) or when the user asks for them.
- Use `sonnet` by default. Use `opus` only for risky or hard work, or a bug whose cause is still unknown after a real attempt. Suggest `/model` when the current model does not fit the task.
- Read only the files the task needs. Suggest `/clear` when the user moves to an unrelated task.

## How to work on an issue or feature
Risky work means: sync, login or email links, AI routes, migrations, stored-data changes.

1. For anything bigger than a small fix, plan first and get the user's approval. For a visual UI change (colour, shape, spacing, layout, new or restyled component), use the `ui-mockup` skill first and do not edit app code until the user approves an option. Small tweaks skip the mockup.
2. Group related requests that touch the same screen or files, about 3 at most. Risky work is always done alone. Ask the user before splitting a batch they asked for together.
3. Build it:
   - Normal work: write the code and tests directly. Load `lift-conventions` and `lift-testing`, plus `lift-ui-style` for UI, when the change is more than a small edit.
   - Risky work: hand it to the `builder` agent with `model: opus`.
   - Either way, follow Rule 3 and run `node .claude/skills/lift-testing/scripts/verify.mjs --changed --no-e2e`.
4. Review it:
   - Normal work: no review agent. Read your own full diff once against this file before calling it finished.
   - Risky work: `reviewer` and `qa`, plus `offline-sync-reviewer` when the diff touches `lift/lib/offline/` or `lift/supabase/migrations/`. Start them at the same time. Fix every blocker, then rerun only the reviews that raised one. Do not commit while any says REWORK.
5. Commit only the files for this task, one logical piece per commit, push a branch, and merge into `main` only after the GitHub Tests run passes (the user's standing instruction). Do this directly for normal work; use the `committer` agent for risky work.
6. Report each check with its real result. If a migration is needed, say it must be applied before the deploy.

Agents: `builder`, `reviewer`, `offline-sync-reviewer`, `qa`, `committer`. Project layout: agents in `.claude/agents/`, skills in `.claude/skills/`, hooks in `.claude/hooks/`. There is no backlog, no state folder and no loop.


