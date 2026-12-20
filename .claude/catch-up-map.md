# Catch up: system map

Read this first when touching Catch up, so you do not have to find your way around. It describes the branch fix/catch-up-and-tab-fixes before origin/main was merged in; if the code disagrees, the code wins, and please fix this file.

## What it does
Suggests extra exercises and sets on the user's remaining training days this week so muscles under their weekly target catch up. Rule-based, no AI. Adding a suggestion makes a copy of the day's routine ("<routine> + catch up") or a new routine named "Catch up", planned on that day. The user's own routine is never edited.

## Files
- lib/catchUp.ts: pure planner `planCatchUp` (no I/O). Picks days (`pickTrainingDays`), subtracts sets already planned, places pieces of about 3 sets per muscle on the best day. Also `historyCounts` (recent workouts count double), `usedByDay`, `isCatchUpRoutine` (name based: "Catch up" or ends with " + catch up").
- lib/catchUpWeek.ts: the saved week (one row per week, table catch_up_weeks): `updateWeek`, `savePlan`, `saveSwap`, `markDone`, `recordAdded`, `livePlan`, `addedStands`, tidy and rebuild of copies (`rebuildCopiesOf`, `tidyCopies`).
- lib/catchUpSwaps.ts: `applySwaps`, `addParts` (an entry may be several parts, each added on its own).
- components/goals/WeeklyGoalsCard.tsx: the card, `addToDay` / `addOnce` (the add), the plan UI.
- lib/offline/remote.ts: `cleanCatchUpData`, `weekTooBig` (what a pulled week row may hold); lib/offline/sync.ts: `writeAndQueue`, the outbox.
- lib/planner.ts: `planDay`, `markGymDay`, `moveDay`, `rescheduleDay`, `swapDays`; all refuse a past date and return false.
- Tests: lib/__tests__/catchUp*.test.ts, components/goals/__tests__/WeeklyGoalsCard*.test.tsx (including .qa), e2e/catch-up-*.e2e.ts.

## Data
Week row: { plan, swaps, added, done } keyed by the first day of the week (settings weekStart).
- plan: trainingDays, additions, unmet.
- swaps: "date|exercise id" to the picked exercise.
- added: date to { routine_id, sets, base_id?, base_sig?, copy_sig?, extra? }.
- done: part keys ("date|exercise id" or "date|picked|original") already added.
Sync is last writer wins for the WHOLE row (nextRenameTime for updated_at). Row capped at MAX_WEEK_BYTES; done capped at 200 keys on pull.

## Caps (lib/catchUp.ts)
MAX_PER_DAY 6 exercises (one extra allowed on a day Catch up has not added to); MAX_SETS 6 per addition; MAX_SETS_PER_DAY 24; MAX_ADDED_SETS_PER_DAY 6 on a day with a routine; MAX_ADDED_SETS_FREE_DAY 12 on a free day (no routine, or a routine named exactly "Catch up"); MAX_CATCH_UP_SETS_PER_EXERCISE 8 (routine sets plus added); TOP_MUSCLES 3. Secondary muscles credit half a set, as lib/muscleCredit.ts creditSets does.

## The add (addToDay)
One writeAndQueue transaction: read planned day and week row, make the copy routine, planDay, recordAdded (also writes the done keys), delete the replaced copy. Any throw rolls back everything, including queued outbox items. Calls for the same date run one after another (module-level lock), the card has a busy ref, and parts already in `done` for a day whose record still stands (`addedStands`) are skipped, so a repeat adds nothing. Failure messages: AddFailed carries the user text ("That day has passed.", "This week's Catch up record is full.").

## Things that bite
- planDay and friends return false on a past date; callers must handle it.
- Do not read week-row state outside the transaction when deciding what to add.
- isCatchUpRoutine is name based; copies are told apart from the user's routines only by name (and source "ai").
- Machine is slow: do not run bare vitest or `--changed` on a big dirty tree; run the specific test files, and leave the full suite and e2e to GitHub.
