---
name: lift-testing
description: How tests are written and run in Lift, and what "done" means. Load before writing tests or reporting a change finished.
---

# Lift testing

CLAUDE.md Rule 3 applies to every feature, bug fix or code change. This skill is the how.

## What to write
1. Unit tests for new or changed logic in `lift/lib/`, in `lib/__tests__/` (or colocated `__tests__`). Model: `lib/__tests__/goals.test.ts`. Plain values, small factories, no mocks for pure logic. Dexie tests import `fake-indexeddb/auto`. Component tests use a `// @vitest-environment jsdom` docblock.
2. Regression tests for every existing behaviour the change touches or could break. When a change alters a settings or row shape, search for tests asserting the old shape and update them to the new shape deliberately.
3. One Playwright spec in `lift/e2e/<name>.e2e.ts` driving the real flow in Chrome, covering every platform or variant the feature supports. Model: `e2e/forgot-password.e2e.ts`.
4. Integration tests in `lift/tests/integration/<name>.itest.ts` when the change's correctness depends on Supabase (data, schema, access rules or login). Models: `rls.itest.ts`, `sync.itest.ts`; accounts come from `local.ts`.

## Integration facts
- They run against local Supabase only (Docker): `npx supabase start`, then `npm run test:integration` from `lift/`. `npx supabase db reset` reapplies the migrations.
- If local Supabase can't run, say so and do not call the change verified.

## E2E facts
- Playwright builds a blank-Supabase, blank-AI-key production copy into `.next-e2e-<port>` and serves it, so it is slow (minutes) and the app is in local-only mode. Supabase, email and AI calls cannot be driven end to end: stub the network with `page.route(...)` or cover the call in a unit test with a fake client.
- After `page.goto`, call `await page.waitForLoadState("networkidle")` before the first click (React must hydrate). Prefer `getByRole`, `getByText`, `getByLabel`. A disabled control needs `force: true`.
- Native input validation (for example `minLength`, `required`) blocks submit before your handler runs: assert `el.validity`, not your own message.
- Think about real use, not only the happy path: another browser or device, a reload, offline, an expired link, a second tap.

## Never
- Run bare `vitest` (watch mode hangs) or `npm run dev`.
- Skip, delete, loosen or ignore a failing test. Find the cause and fix the code or the test. A flaky test that passes alone and fails only in the full suite is reported as flaky, never hidden.

## Running
From the project root run the one script. It runs `tsc`, lint, the unit tests with coverage in one pass (`npm run test:coverage`, thresholds in `lift/vitest.config.ts`; with `--unit` it runs only those files and skips the thresholds) and the e2e spec(s) you name, prints each command's real exit code, and writes `.claude/last-verify.json`:

    node .claude/skills/lift-testing/scripts/verify.mjs --changed --no-e2e

Browser tests run on GitHub, not locally (CLAUDE.md Rule 3 item 4).

Options: `--e2e <spec> [<spec>...]`, `--unit <file> [<file>...]` (only those unit files instead of the full suite), `--changed` (only the unit tests related to files changed since HEAD, about 1 to 2 minutes), `--integration` (also runs the integration tests), `--no-e2e`. `--changed` and `--unit` are a fast loop while building: the result is marked PARTIAL and the full suite and coverage thresholds are not run. The full suite and coverage run on GitHub (CLAUDE.md Rule 3 item 4), so no local full run is needed. Never pipe the command through `tail`, `head` or `grep`: that hides the exit code. A full unit run takes several minutes and the e2e run builds the app, so use a long timeout (600000 ms) or run it in the background.

## Done means
Every check ran and passed, or you say plainly which did not and why. In your final message list: unit, regression, integration (when it applies), e2e, `tsc`, lint, each with its result. Never say a feature works without a passing e2e run.
