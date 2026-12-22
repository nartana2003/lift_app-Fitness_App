"use client";

// Read helpers over the local store.
import { db, type SetRow, type WorkoutRow } from "./offline/db";
import { bestsFromHistory, emptyBests, type Bests } from "./prs";
import { addDays, startOfWeek } from "./stats";
import { BASELINE_WEEKS } from "./trainingLoad";

export type ExerciseSession = { workout: WorkoutRow; sets: SetRow[] };

/** Sessions of one exercise, newest first. */
export async function exerciseSessions(exerciseId: string, limit = 50): Promise<ExerciseSession[]> {
  const wes = await db.workout_exercises.where("exercise_id").equals(exerciseId).toArray();
  const workouts = await db.workouts.bulkGet(wes.map((w) => w.workout_id));
  const out: ExerciseSession[] = [];
  for (let i = 0; i < wes.length; i++) {
    const w = workouts[i];
    if (!w || !w.ended_at) continue;
    const sets = (await db.sets.where("workout_exercise_id").equals(wes[i].id).toArray()).sort(
      (a, b) => a.set_no - b.set_no,
    );
    if (sets.length) out.push({ workout: w, sets });
  }
  // Merge if the same exercise appears twice in one workout.
  const merged = new Map<string, ExerciseSession>();
  for (const s of out) {
    const m = merged.get(s.workout.id);
    if (m) m.sets.push(...s.sets);
    else merged.set(s.workout.id, { ...s, sets: [...s.sets] });
  }
  return [...merged.values()]
    .sort((a, b) => b.workout.started_at.localeCompare(a.workout.started_at))
    .slice(0, limit);
}

export async function lastSession(exerciseId: string): Promise<ExerciseSession | undefined> {
  return (await exerciseSessions(exerciseId, 1))[0];
}

export async function exerciseBests(exerciseId: string, excludeWorkoutId?: string): Promise<Bests> {
  const sessions = (await exerciseSessions(exerciseId, 1000)).filter((s) => s.workout.id !== excludeWorkoutId);
  return sessions.length ? bestsFromHistory(sessions.map((s) => s.sets)) : emptyBests();
}

export type WorkoutDetail = WorkoutRow & {
  exercises: { id: string; exercise_id: string; position: number; sets: SetRow[] }[];
  volume: number;
  setCount: number;
};

/** Details for several workouts with two bulk reads (exercises, then sets), grouped in memory. */
async function detailsFor(ws: WorkoutRow[]): Promise<WorkoutDetail[]> {
  if (ws.length === 0) return [];
  const wes = await db.workout_exercises.where("workout_id").anyOf(ws.map((w) => w.id)).toArray();
  const sets = await db.sets.where("workout_exercise_id").anyOf(wes.map((we) => we.id)).toArray();
  const setsByWe = new Map<string, SetRow[]>();
  for (const s of sets) {
    const list = setsByWe.get(s.workout_exercise_id);
    if (list) list.push(s);
    else setsByWe.set(s.workout_exercise_id, [s]);
  }
  const wesByWorkout = new Map<string, typeof wes>();
  for (const we of wes) {
    const list = wesByWorkout.get(we.workout_id);
    if (list) list.push(we);
    else wesByWorkout.set(we.workout_id, [we]);
  }
  return ws.map((w) => {
    let volume = 0;
    let setCount = 0;
    const exercises = (wesByWorkout.get(w.id) ?? [])
      .sort((a, b) => a.position - b.position)
      .map((we) => {
        const own = (setsByWe.get(we.id) ?? []).sort((a, b) => a.set_no - b.set_no);
        for (const s of own) {
          if (s.is_warmup) continue;
          volume += s.reps * s.weight;
          setCount++;
        }
        return { ...we, sets: own };
      });
    return { ...w, exercises, volume, setCount };
  });
}

export async function workoutDetail(w: WorkoutRow): Promise<WorkoutDetail> {
  return (await detailsFor([w]))[0];
}

/** Finished workouts in [from, to), newest first, with details. */
export async function workoutsBetween(from: Date, to: Date): Promise<WorkoutDetail[]> {
  const ws = await db.workouts
    .where("started_at")
    .between(from.toISOString(), to.toISOString(), true, false)
    .filter((w) => !!w.ended_at)
    .reverse()
    .sortBy("started_at");
  return detailsFor(ws);
}

/** Finished workouts of the usual weeks and this one: what weeklyLoad() (lib/trainingLoad.ts) needs. */
export const loadWorkouts = (weekStart: 0 | 1) =>
  workoutsBetween(addDays(startOfWeek(new Date(), weekStart), -7 * BASELINE_WEEKS), new Date(Date.now() + 864e5));

/** Every exercise that has been logged in a finished workout, most recently done first. */
export async function loggedExercises(): Promise<{ exercise_id: string; last: string; count: number }[]> {
  const [wes, workouts] = await Promise.all([db.workout_exercises.toArray(), db.workouts.toArray()]);
  const byId = new Map(workouts.map((w) => [w.id, w]));
  const acc = new Map<string, { last: string; count: number }>();
  for (const we of wes) {
    const w = byId.get(we.workout_id);
    if (!w?.ended_at) continue;
    const cur = acc.get(we.exercise_id);
    if (!cur) acc.set(we.exercise_id, { last: w.started_at, count: 1 });
    else {
      cur.count++;
      if (w.started_at > cur.last) cur.last = w.started_at;
    }
  }
  return [...acc.entries()]
    .map(([exercise_id, v]) => ({ exercise_id, ...v }))
    .sort((a, b) => b.last.localeCompare(a.last));
}

/** All finished workouts (the local store only holds a year or so, so this stays small). */
export const allWorkouts = () => workoutsBetween(new Date(2000, 0, 1), new Date(Date.now() + 864e5));
