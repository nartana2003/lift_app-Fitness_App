"use client";

// "Use in routine" on the summaries: the rule-based fix for a stalled lift, applied
// through the same applyFix() as the Stalled lifts card, with an undo.
import type { GoalType } from "@/lib/goals";
import { increment } from "@/lib/overload";
import type { Equipment } from "@/lib/muscles";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import { db } from "@/lib/offline/db";
import { listRoutines, updateRoutine, type Routine, type RoutineExerciseInput } from "@/lib/routines";
import { fixInProgress } from "@/lib/stallRule";
import type { StalledLift } from "@/lib/summary";
import { APPLIED_KEY, applyFix, type AppliedFix, type Fix } from "./PlateauCard";

const DELOAD_PERCENT = 60;

const fix = (over: Partial<Fix> & Pick<Fix, "kind" | "reason" | "duration_weeks">): Fix => ({
  rep_range: null,
  swap_exercise_id: null,
  extra_sets: null,
  deload_percent: null,
  deload_weight: null,
  ...over,
});

/**
 * The fix the app's rules give for a stall. Same answer as ruleFixOf() in
 * lib/ai/plateau-fix.ts, which is server-only (checked by a test). Null when effort
 * is rising at the same weight: the Stalled lifts card offers no fix there either.
 */
export function ruleFixFor(lift: Pick<StalledLift, "plateau" | "recent" | "weight">, goal: GoalType | null, equipment: Equipment | string): Fix | null {
  const { weeks, advice, reps: byReps } = lift.plateau;
  if (advice === FATIGUE_ADVICE) return null;
  if (weeks >= 6) {
    const step = increment(equipment) || 0.5;
    const w = Math.max(step, Math.round((Math.round((lift.weight * DELOAD_PERCENT) / 100 / step) * step) * 100) / 100);
    return fix({ kind: "deload", reason: advice, duration_weeks: 1, deload_percent: DELOAD_PERCENT, deload_weight: lift.weight > 0 ? w : null });
  }
  const sorted = lift.recent[lift.recent.length - 1].sets.map((s) => s.reps).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const typical = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  if (weeks >= 4 && byReps && typical >= 30) return fix({ kind: "extra_set", reason: "Add a set to raise weekly volume.", duration_weeks: 3, extra_sets: 1 });
  if (weeks >= 4) {
    const range = byReps
      ? typical <= 7
        ? { min: 8, max: 12 }
        : typical <= 12
          ? { min: 12, max: 20 }
          : { min: Math.max(20, typical), max: Math.max(30, typical + 1) }
      : goal === "strength" && typical > 5
        ? { min: 3, max: 5 }
        : typical <= 7
          ? { min: 8, max: 12 }
          : { min: 5, max: 8 };
    return fix({ kind: "rep_range", reason: advice, duration_weeks: 4, rep_range: range });
  }
  return fix({ kind: "extra_set", reason: advice, duration_weeks: 3, extra_sets: 1 });
}

/** A routine's list with the first entry per exercise, as applyFixToRoutine() keeps it: sync can leave a lift in twice. */
const inputs = (list: { exercise_id: string; target_sets: number; target_reps: string }[]): Required<RoutineExerciseInput>[] =>
  list
    .filter((e, i) => list.findIndex((x) => x.exercise_id === e.exercise_id) === i)
    .map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets, target_reps: e.target_reps }));

/** Meta key: the last change per lift made with "Use in routine", so Undo is still there after leaving the screen. */
export const UNDO_KEY = "stall_undo";

const appliedMap = async () => ((await db.meta.get(APPLIED_KEY))?.value as Record<string, AppliedFix> | undefined) ?? {};
const undoMap = async () => ((await db.meta.get(UNDO_KEY))?.value as Record<string, AppliedChange> | undefined) ?? {};

/** What was changed, so it can be put back. */
export type AppliedChange = {
  exerciseId: string;
  routines: { id: string; name: string; before: Required<RoutineExerciseInput>[]; after: Required<RoutineExerciseInput>[] }[];
  appliedAt: string;
  previous: AppliedFix | null;
};

const TABLES = [db.routines, db.routine_exercises, db.outbox, db.meta];

/**
 * applyFix() in one transaction with its outbox entries, so either every routine with
 * the lift changes or none does. No exercise is added, so the favourites stay as they were.
 * The change is stored with it for a later undo.
 */
export async function applyWithUndo(exerciseId: string, f: Fix, headline: string, now = new Date()): Promise<AppliedChange> {
  return db.transaction("rw", TABLES, async () => {
    const had = (await listRoutines()).filter((r) => r.exercises.some((e) => e.exercise_id === exerciseId));
    const previous = (await appliedMap())[exerciseId] ?? null;
    const favorites = await db.meta.get("favorites");
    await applyFix(exerciseId, f, headline, now);
    if (favorites) await db.meta.put(favorites);
    else await db.meta.delete("favorites");
    const after = new Map((await listRoutines()).map((r) => [r.id, inputs(r.exercises)]));
    const change: AppliedChange = {
      exerciseId,
      // A lighter week changes no routine.
      routines: f.kind === "deload" ? [] : had.map((r) => ({ id: r.id, name: r.name, before: inputs(r.exercises), after: after.get(r.id)! })),
      appliedAt: now.toISOString(),
      previous,
    };
    await db.meta.put({ key: UNDO_KEY, value: { ...(await undoMap()), [exerciseId]: change } });
    return change;
  });
}

/**
 * The stored change when Undo still makes sense, with only the routines that still have
 * the applied targets. Null once another fix was applied, this one has run out, or every
 * routine was changed since.
 */
export function undoable(c: AppliedChange | undefined, applied: Record<string, AppliedFix>, routines: Pick<Routine, "id" | "exercises">[], now: Date): AppliedChange | null {
  const rec = c && applied[c.exerciseId];
  if (!rec || rec.applied_at !== c.appliedAt) return null;
  if (rec.kind === "deload") return Date.parse(rec.until) > now.getTime() ? c : null;
  if (!fixInProgress(applied, c.exerciseId, now)) return null;
  const targets = (list: Required<RoutineExerciseInput>[]) => JSON.stringify(list.find((e) => e.exercise_id === c.exerciseId));
  const still = c.routines.filter((r) => {
    const cur = routines.find((x) => x.id === r.id);
    return !!cur && targets(inputs(cur.exercises)) === targets(r.after);
  });
  return still.length ? { ...c, routines: still } : null;
}

/**
 * Puts the lift's old sets and reps back. A routine edited since keeps those edits: only
 * entries of the lift that still have the applied targets go back. That covers edits made
 * here and edits from another device that were already pulled; one not pulled yet is not
 * known here, so it is not protected. A routine deleted since stays deleted.
 */
export async function undoApplied(c: AppliedChange): Promise<void> {
  await db.transaction("rw", TABLES, async () => {
    const now = new Map((await listRoutines()).map((r) => [r.id, inputs(r.exercises)]));
    for (const r of c.routines) {
      const cur = now.get(r.id);
      if (!cur) continue;
      const old = r.before.find((e) => e.exercise_id === c.exerciseId)!;
      const set = r.after.find((e) => e.exercise_id === c.exerciseId)!;
      const next =
        JSON.stringify(cur) === JSON.stringify(r.after)
          ? r.before
          : cur.map((e) => (e.exercise_id === c.exerciseId && e.target_sets === set.target_sets && e.target_reps === set.target_reps ? old : e));
      if (JSON.stringify(next) !== JSON.stringify(cur)) await updateRoutine(r.id, { exercises: next, favorite: false });
    }
    const undos = { ...(await undoMap()) };
    if (undos[c.exerciseId]?.appliedAt === c.appliedAt) {
      delete undos[c.exerciseId];
      await db.meta.put({ key: UNDO_KEY, value: undos });
    }
    const map = { ...(await appliedMap()) };
    if (map[c.exerciseId]?.applied_at !== c.appliedAt) return;
    if (c.previous) map[c.exerciseId] = c.previous;
    else delete map[c.exerciseId];
    // APPLIED_KEY, spelled out for the test that lists every meta key written.
    await db.meta.put({ key: "plateau_fix_applied", value: map });
  });
}
