"use client";

// Adding missed sets and exercises to a finished workout, and removing sets (the history detail page's Edit).
import { db, uuid, type SetRow, type WorkoutExerciseRow } from "./offline/db";
import { writeAndQueue } from "./offline/sync";

const TABLES = [db.workouts, db.workout_exercises, db.sets];

const blankSet = (workoutExerciseId: string, completedAt: string): SetRow => ({
  id: uuid(),
  workout_exercise_id: workoutExerciseId,
  set_no: 1,
  reps: 0,
  weight: 0,
  is_warmup: false,
  rir: null,
  completed_at: completedAt,
});

/** Nothing logged: no reps, time or distance. Finish does not save these sets either. */
const isBlank = (s: SetRow) => !(s.reps > 0) && !(Number(s.duration_sec) > 0) && !(Number(s.distance_km) > 0);

/** Adds a set after the exercise's last one, with the same numbers. Returns its id, or null if the exercise is gone. */
export async function addPastSet(workoutExerciseId: string): Promise<string | null> {
  let id: string | null = null;
  await writeAndQueue(TABLES, async () => {
    const we = await db.workout_exercises.get(workoutExerciseId);
    const w = we && (await db.workouts.get(we.workout_id));
    if (!w) return [];
    const sets = await db.sets.where("workout_exercise_id").equals(workoutExerciseId).sortBy("set_no");
    const last = sets.at(-1);
    const blank = blankSet(workoutExerciseId, w.ended_at ?? w.started_at);
    const row: SetRow = last ? { ...last, id: blank.id, set_no: last.set_no + 1, is_warmup: false, rir: null, completed_at: blank.completed_at } : blank;
    await db.sets.add(row);
    id = row.id;
    return [{ table: "sets", op: "upsert", row }];
  });
  return id;
}

/** Adds exercises at the end of the workout, each with one blank set to fill in. Returns the new sets' ids. */
export async function addPastExercises(workoutId: string, exerciseIds: string[]): Promise<string[]> {
  let ids: string[] = [];
  await writeAndQueue(TABLES, async () => {
    const w = await db.workouts.get(workoutId);
    if (!w) return [];
    const existing = await db.workout_exercises.where("workout_id").equals(workoutId).toArray();
    const next = Math.max(-1, ...existing.map((e) => e.position)) + 1;
    const wes: WorkoutExerciseRow[] = exerciseIds.map((exercise_id, i) => ({ id: uuid(), workout_id: workoutId, exercise_id, position: next + i }));
    const sets = wes.map((we) => blankSet(we.id, w.ended_at ?? w.started_at));
    await db.workout_exercises.bulkAdd(wes);
    await db.sets.bulkAdd(sets);
    ids = sets.map((s) => s.id);
    // Exercises first: a set points at its exercise on the server.
    return [
      ...wes.map((row) => ({ table: "workout_exercises" as const, op: "upsert" as const, row })),
      ...sets.map((row) => ({ table: "sets" as const, op: "upsert" as const, row })),
    ];
  });
  return ids;
}

/**
 * Removes the given sets of one workout, and any exercise left with none. With `blankOnly`, sets with
 * something logged are kept. The workout's last set always stays: deleting the workout is its own action.
 */
export async function removePastSets(setIds: string[], blankOnly = false): Promise<void> {
  if (!setIds.length) return;
  await writeAndQueue(TABLES, async () => {
    const gone = (await db.sets.bulkGet(setIds)).filter((s): s is SetRow => !!s && (!blankOnly || isBlank(s)));
    const first = gone[0] && (await db.workout_exercises.get(gone[0].workout_exercise_id));
    if (first) {
      const weIds = await db.workout_exercises.where("workout_id").equals(first.workout_id).primaryKeys();
      if ((await db.sets.where("workout_exercise_id").anyOf(weIds).count()) <= gone.length) gone.shift();
    }
    await db.sets.bulkDelete(gone.map((s) => s.id));
    const empty: string[] = [];
    for (const weId of new Set(gone.map((s) => s.workout_exercise_id))) {
      if ((await db.sets.where("workout_exercise_id").equals(weId).count()) === 0) empty.push(weId);
    }
    await db.workout_exercises.bulkDelete(empty);
    return [
      ...gone.map((s) => ({ table: "sets" as const, op: "delete" as const, row: { id: s.id } })),
      ...empty.map((id) => ({ table: "workout_exercises" as const, op: "delete" as const, row: { id } })),
    ];
  });
}
