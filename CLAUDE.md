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
The user's 5-hour usage limit runs out fast, so keep usage low:
- Small jobs (wording, spacing, labels, one-line fixes, small edits, git questions) are done directly in the main conversation. Do not start `builder`, `reviewer`, `qa` or `committer` for them, and the test rules in Rule 3 still apply. This overrides "do not write the code in the main conversation" below.
- Use the cheapest model that fits: `sonnet` by default, `opus` only for risky or hard work. Suggest the user switch with `/model` when a task is simple.

## How to work on an issue or feature
When asked to fix a GitHub issue or build a feature, do not write the code in the main conversation. Follow these steps:
0. Batch related work. When several requests are queued, group those that touch the same screen, files or area into one builder run, one final gate, one review and one merge. Keep these safeguards so a batch stays safe:
   - Cap a batch at about 3 related changes, or whatever one reviewer can read in one pass. Split a larger one.
   - Keep risky work out of a batch: sync, login or email links, AI routes, migrations. Those run alone.
   - The builder makes one logical piece at a time and tells the committer how to split the files, so each piece is its own commit when the files are separable.
   - The reviewer reports blockers per piece. Only the piece with a blocker goes back to the builder; the passing pieces are not redone or held up.
   - Do not batch jobs that are unrelated or that depend on separate user decisions. Ask the user before splitting a batch they asked for together.
1. For anything bigger than a small fix, plan first and get the user's approval.
   For a visual UI change (colour, shape, spacing, layout, new or restyled component), use the `ui-mockup` skill in the main conversation first: screenshot the current screen, show 2-3 options in a mock HTML, and do not edit app code until the user approves one. Small tweaks skip the mockup and go straight to `builder`.
2. Choose the builder's model by how complex the task is, not by its type or how many files it touches (the Agent tool's `model` setting; the agent file defaults to opus, so always set it). A model the user names wins.
   - Use `sonnet` (Sonnet 5.5) when the path is clear: an approved design with few open decisions, following patterns already in the code. This includes new features and changes across several files.
   - Use `opus` (Opus 5.5) when the work is hard or a mistake is costly: sync, login, AI routes, migrations, stored-data changes, new design decisions in the logic, or a bug whose cause is not yet known.
   - When unsure, start with `sonnet`. If it fails its checks twice, or the reviewer finds a logic blocker, rerun that piece with `opus`.
   Hand the task to the `builder` agent. It reads this file, the `lift-conventions`, `lift-ui-style` and `lift-testing` skills, writes the code and the tests, and runs `node .claude/skills/lift-testing/scripts/verify.mjs --changed --no-e2e` (Rule 3 item 4).
3. Review to match the risk:
   - Small (wording, spacing, labels, styling): no review agent.
   - Normal (features, logic): the `reviewer` agent.
   - Risky (sync, login or email links, AI routes, migrations): `reviewer`, `qa`, and `offline-sync-reviewer` when the diff touches `lift/lib/offline/` or `lift/supabase/migrations/`. Start them at the same time.
4. Fix every blocker, then run again the reviews that raised one.
5. Once every review needed says PASS, hand the finished change to the `committer` agent. It commits only the files for this task, pushes a branch, and merges it into `main` only after the GitHub Tests run passes (the user's standing instruction). If a review says REWORK, go back to step 2 and do not commit.
6. Report each check with its real result. If a migration is needed, say it must be applied before the deploy.

Agents: `builder`, `reviewer`, `offline-sync-reviewer`, `qa`, `committer`. Project layout: agents in `.claude/agents/`, skills in `.claude/skills/`, hooks in `.claude/hooks/`. There is no backlog, no state folder and no loop.


