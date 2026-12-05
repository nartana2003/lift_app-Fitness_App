# Backlog

Status values: done (verified, not committed), in progress, queued, open.

## Exercise detail screen (lift/app/(tabs)/exercises/[id])

Status: committed 5bd5772. Verified with scoped tsc, lint, unit and e2e; full suite and coverage not confirmed.

- Rename in the header is a pill button, 44px tap target.
- PageHeader back link has a 44px tap target.
- Play glyph replaced by an inline SVG icon.
- Rename and Delete sheets: dialog role, Escape, focus handling, focus trap, Cancel button, input label. Delete sheet opens on Cancel.
- Delete buttons use the text-bad token.
- Loading and not-found states show a header, back link and message.
- AddToWorkoutButton shows disabled while loading (no layout shift).
- ExerciseDemo: only the visible frame is read out, reduced motion respected, empty state labelled.
- SessionLog uses the Collapsible pattern.
- PrHistory local type renamed to PrRecord.
- Overlay left as bg-black/40 (all other sheets use it, no token exists).

## History set rows (lift/app/(tabs)/history/[id])

Status: committed 50f87eb. Scoped tsc, lint, unit and e2e passed; full suite and coverage not confirmed.

- Move the record badges (Weight, Reps, Volume) out from under the set line into a right-hand third column of the set row.
- Header row gets a matching third cell. Badges wrap at 390px. Edit mode must still fit.

## Progress chart (lift/components/progress/VolumeChart.tsx)

Status: committed 574ee6e (only the chartSummary hunk of lib/progress.ts; the rest of that file is another task's work). Scoped tsc, lint, unit and e2e passed; full suite and coverage not confirmed. Fixed a real bug on the way: Recharts throttled mousemove, so a fast click read a stale point (throttledEvents now excludes mousemove).

- Default selection is the current week (last point) for Volume, Workouts and Duration, also after changing metric or range.
- Tapping a point shows that week's value and the selection stays. No reset on pointer leave.
- The range total is no longer shown.
- Selected point gets a visible ink dot.

## Open items

- Chart hex colours (ExerciseHistory.tsx and VolumeChart.tsx use #e5e7eb, #6b7280, #111111). Not tokens, near-invisible line in dark theme. Skipped on request. Fix later with var(--border), var(--muted), var(--accent).
- Full unit suite and coverage on 2026-12-05 after the three UI commits (idle machine): 205 files, 4029 tests passed. Statements 92.24, branches 89.00, functions 88.59, lines 93.43. Meets the config floors (lines and statements 90, branches 88, functions 87). Branches and functions are still under the 90 target of CLAUDE.md.
- An earlier run on a busy machine failed 2 tests that pass alone: ReminderSettings.dayTimes and CoachSetup. They are load flakes. Earlier flaky under load: skipStats, catchUp, ExerciseCardLighterWeek, RoutineList.
- CLAUDE.md says there is no backlog file. This file was added on request. Decide whether to update that line.

## Skipped removal, catch-up, Profile and Feedback, coverage gate, secondary muscles

Status: in progress, final verify not yet run, not committed.

- Skipped workouts section removed from Progress and the recap (code and tests written).
- Catch-up planner: per-day cap of 24 sets and a recovery rule that avoids days next to the same muscle (code, unit tests and e2e written; catch-up e2e passed once).
- Issue 41 and the late Feedback list: Profile no-flash and feedback fixes (targeted unit and 4 e2e specs passed once).
- Coverage gate: thresholds in lift/vitest.config.ts, coverage step in verify.mjs, .githooks/pre-push. Mark pre-push executable when committing: git update-index --chmod=+x .githooks/pre-push
- Secondary muscles: show them on the exercise detail page and credit them at half a set in Progress, weekly goals and the body map. Builder working.

## More open items

- Raise coverage thresholds from branches 88 and functions 87 to 90. Baseline 2026-12-04: statements 91.66, lines 92.86, branches 88.18, functions 87.35.
- Prove flaky tests stable: RoutineList, WeeklyGoalsCard, CoachSetup, ExerciseCard, ExerciseCardLighterWeek, sample. Fixed with a 5000 ms Testing Library timeout in lift/vitest.setup.ts. Run twice more on a quiet machine.
- Striped projection on Weekly goals bars sometimes shows nothing. Not reproduced. Causes: no planned routine or catch-up additions, sessions already met, muscle at target, thin 8 px bar.
- The summary AI route still requires skipped and moved fields. RecapCard sends zeros. Remove them in a separate AI-route change.
- Catch-up: a day at 23 sets can still end at 26; two workouts on one day count as one session; exercise choice favours history; sets only, no reps or load; MAX_SETS_PER_DAY (24) is a guess.
- Try isolate: false in Vitest to cut about 3.5 minutes. Silence the Vite CJS config warning. Add CI once a remote exists.
- Run npm and Vitest from the C:/ path. A lowercase c: working directory loads two Vitest copies and fails every test.
- Two e2e runs at once corrupt the shared .next-e2e-<port> folder. Serialise e2e runs.
