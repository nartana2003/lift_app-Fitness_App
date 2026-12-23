"use client";

// Saved routines: a named list of exercises with a target number of sets and a rep range.
// Stored on-device first and queued for sync, like workouts.
import Dexie from "dexie";
import { db, uuid, type ActiveWorkout, type RoutineExerciseRow, type RoutineRow } from "./offline/db";
import { enqueue } from "./offline/sync";
import { addFavorites } from "./favorites";
import { cardioMinutes, elapsedSec, isCardio, minutesText, routineTarget } from "./cardio";
import { lastSession } from "./history";

export type RoutineExerciseInput = { exercise_id: string; target_sets?: number; target_reps?: string };
export type Routine = RoutineRow & { exercises: RoutineExerciseRow[] };

export const DEFAULT_SETS = 3;
export const DEFAULT_REPS = "8-12";

/** "8-12" from the reps actually done, "10" if they were all the same. */
export function repRangeFrom(reps: number[]): string {
  const r = reps.filter((n) => n > 0);
  if (r.length === 0) return DEFAULT_REPS;
  const lo = Math.min(...r);
  const hi = Math.max(...r);
  return lo === hi ? String(lo) : `${lo}-${hi}`;
}

/** Target reps for an exercise the catch-up plan adds: what the user did last time, else DEFAULT_REPS. */
export async function lastRepsTarget(exerciseId: string): Promise<string> {
  const last = await lastSession(exerciseId);
  return repRangeFrom(last?.sets.filter((s) => !s.is_warmup).map((s) => s.reps) ?? []);
}

/** Cardio saved from a workout: the minutes done, else the target it was started with, else the default. */
const doneCardio = (exerciseId: string, seconds: number, target?: string): RoutineExerciseInput => ({
  exercise_id: exerciseId,
  target_sets: 1,
  target_reps: minutesText(seconds > 0 ? seconds / 60 : cardioMinutes(target)),
});

/** One exercise of a finished workout as a routine exercise. */
export function routineExerciseFromLogged(
  exerciseId: string,
  sets: readonly { is_warmup: boolean; reps: number; duration_sec?: number | null }[],
): RoutineExerciseInput {
  const work = sets.filter((x) => !x.is_warmup);
  if (isCardio(exerciseId)) return doneCardio(exerciseId, work.reduce((a, x) => a + (x.duration_sec ?? 0), 0));
  return { exercise_id: exerciseId, target_sets: Math.max(1, work.length), target_reps: repRangeFrom(work.map((x) => x.reps)) };
}

/** The exercises of an in-progress workout as routine exercises (working sets only, in order). */
export function routineExercisesFromActive(w: Pick<ActiveWorkout, "exercises">, now = Date.now()): RoutineExerciseInput[] {
  return w.exercises
    .map((e) => {
      const work = e.sets.filter((s) => !s.is_warmup);
      if (isCardio(e.exercise_id)) {
        // Only time that Finish saves: ticked sets and a running stopwatch.
        const sec = work.reduce((a, s) => a + (s.timer_from != null ? elapsedSec(s.timer_from, now) : s.done ? Number(s.duration_sec) || 0 : 0), 0);
        return doneCardio(e.exercise_id, sec, e.target_reps);
      }
      const reps = work.map((s) => Number(s.reps) || 0);
      return {
        exercise_id: e.exercise_id,
        target_sets: Math.max(1, work.length),
        target_reps: reps.some((n) => n > 0) ? repRangeFrom(reps) : (e.target_reps ?? DEFAULT_REPS),
      };
    })
    .filter((e, i, all) => all.findIndex((x) => x.exercise_id === e.exercise_id) === i);
}

const toRows = (routineId: string, list: RoutineExerciseInput[]): RoutineExerciseRow[] =>
  list.map(routineTarget).map((e, position) => ({
    id: uuid(),
    routine_id: routineId,
    exercise_id: e.exercise_id,
    position,
    target_sets: Math.max(1, Math.round(e.target_sets ?? DEFAULT_SETS)),
    target_reps: e.target_reps?.trim() || DEFAULT_REPS,
  }));

export async function createRoutine(input: {
  name: string;
  exercises: RoutineExerciseInput[];
  source?: RoutineRow["source"];
  kind?: RoutineRow["kind"];
  notes?: string;
  /** The split day this routine belongs to. Left out: no link (the field is not written). */
  split_day_id?: string | null;
  /** Star its exercises (default true). The catch-up plan passes false so its picks do not become favourites. */
  favorite?: boolean;
  /** Link fields (Save from link). Left out: null, as before. */
  source_url?: string | null;
  platform?: RoutineRow["platform"];
  thumbnail_url?: string | null;
  creator?: string | null;
}): Promise<string> {
  const row: RoutineRow = {
    id: uuid(),
    name: input.name.trim() || "My routine",
    day_label: null,
    source: input.source ?? "manual",
    kind: input.kind ?? "routine",
    source_url: input.source_url || null,
    platform: input.platform ?? null,
    thumbnail_url: input.thumbnail_url || null,
    creator: input.creator || null,
    notes: input.notes?.trim() || null,
    created_at: new Date().toISOString(),
  };
  if (input.split_day_id !== undefined) row.split_day_id = input.split_day_id || null;
  const exercises = toRows(row.id, input.exercises);
  // Local write and outbox entries commit together, so a pull cannot land in between.
  await db.transaction("rw", db.routines, db.routine_exercises, db.outbox, async () => {
    await db.routines.put(row);
    await db.routine_exercises.bulkPut(exercises);
    await enqueue([
      { table: "routines", op: "upsert", row },
      ...exercises.map((r) => ({ table: "routine_exercises" as const, op: "upsert" as const, row: r })),
    ]);
  });
  if (input.favorite !== false) await addFavorites(input.exercises.map((e) => e.exercise_id));
  return row.id;
}

/** Change the name/notes and/or replace the exercise list. `favorite: false` leaves the exercises unstarred. */
export async function updateRoutine(
  id: string,
  patch: { name?: string; notes?: string | null; exercises?: RoutineExerciseInput[]; split_day_id?: string | null; favorite?: boolean },
) {
  const cur = await db.routines.get(id);
  if (!cur) return;
  const next: RoutineRow = {
    ...cur,
    name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
    notes: patch.notes !== undefined ? patch.notes?.trim() || null : cur.notes,
  };
  if (patch.split_day_id !== undefined) next.split_day_id = patch.split_day_id || null;
  const items: Parameters<typeof enqueue>[0] = [{ table: "routines", op: "upsert", row: next }];
  let fresh: RoutineExerciseRow[] | undefined;
  let old: RoutineExerciseRow[] = [];
  if (patch.exercises) {
    old = await db.routine_exercises.where("routine_id").equals(id).toArray();
    fresh = toRows(id, patch.exercises);
    for (const o of old) items.push({ table: "routine_exercises", op: "delete", row: { id: o.id } });
    for (const r of fresh) items.push({ table: "routine_exercises", op: "upsert", row: r });
  }
  await db.transaction("rw", db.routines, db.routine_exercises, db.outbox, async () => {
    await db.routines.put(next);
    if (fresh) {
      await db.routine_exercises.bulkDelete(old.map((o) => o.id));
      await db.routine_exercises.bulkPut(fresh);
    }
    await enqueue(items);
  });
  if (patch.exercises && patch.favorite !== false) await addFavorites(patch.exercises.map((e) => e.exercise_id));
  // A Catch up copy of this routine planned later this week follows the edit (lib/catchUpWeek.ts).
  // Loaded on demand (that module imports this one); a failure there never fails the save.
  // Inside a caller's transaction it runs once that commits (it uses other tables).
  if (patch.exercises || patch.name !== undefined) {
    const rebuild = () => import("./catchUpWeek").then((m) => m.rebuildCopiesOf(id)).catch(() => undefined);
    let t = Dexie.currentTransaction;
    if (!t) await rebuild();
    else {
      while (t.parent) t = t.parent;
      t.on("complete", () => void rebuild());
    }
  }
}

/** Link a routine to a split day, or unlink it with null. Never touches its exercises. */
export const linkRoutineToDay = (routineId: string, dayId: string | null) =>
  updateRoutine(routineId, { split_day_id: dayId });

/**
 * Unlink every routine whose split day is not in `dayIds` (the day was deleted or
 * the split replaced). The routines are kept and become unassigned. Returns how many.
 */
export async function unlinkRoutinesOutside(dayIds: ReadonlySet<string>): Promise<number> {
  const stale = (await db.routines.toArray()).filter((r) => !!r.split_day_id && !dayIds.has(r.split_day_id));
  for (const r of stale) await updateRoutine(r.id, { split_day_id: null });
  return stale.length;
}

export async function deleteRoutine(id: string) {
  const old = await db.routine_exercises.where("routine_id").equals(id).toArray();
  await db.transaction("rw", db.routines, db.routine_exercises, db.outbox, async () => {
    await db.routine_exercises.bulkDelete(old.map((o) => o.id));
    await db.routines.delete(id);
    // Unsent uploads of the routine and its exercises are dropped: they would
    // only recreate it, or fail on the deleted parent.
    await db.outbox
      .filter((i) => i.op === "upsert" && ((i.table === "routines" && i.row.id === id) || (i.table === "routine_exercises" && i.row.routine_id === id)))
      .delete();
    // The server deletes the routine's exercises along with it (cascade).
    await enqueue([{ table: "routines", op: "delete", row: { id } }]);
  });
}

/** A copy named "<name> (copy)" with the same exercises, sets and reps. Not linked to a split day, not starred again. */
export async function duplicateRoutine(id: string): Promise<string | undefined> {
  const r = await getRoutine(id);
  if (!r) return undefined;
  return createRoutine({
    name: `${r.name} (copy)`,
    notes: r.notes ?? undefined,
    exercises: r.exercises.map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets, target_reps: e.target_reps })),
    favorite: false,
  });
}

export async function getRoutine(id: string): Promise<Routine | undefined> {
  const r = await db.routines.get(id);
  if (!r) return undefined;
  const exercises = (await db.routine_exercises.where("routine_id").equals(id).toArray()).sort((a, b) => a.position - b.position);
  return { ...r, exercises };
}

/** All routines, newest first, each with its exercises in order. */
export async function listRoutines(): Promise<Routine[]> {
  const [rs, es] = await Promise.all([db.routines.toArray(), db.routine_exercises.toArray()]);
  const by = new Map<string, RoutineExerciseRow[]>();
  for (const e of es) by.set(e.routine_id, [...(by.get(e.routine_id) ?? []), e]);
  return rs
    .map((r) => ({ ...r, exercises: (by.get(r.id) ?? []).sort((a, b) => a.position - b.position) }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}
