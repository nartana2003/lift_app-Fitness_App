"use client";

// Live-workout state machine over the persisted `active` row.
import { db, uuid, type ActiveExercise, type ActiveSet, type ActiveWorkout, type SetRow } from "./offline/db";
import { enqueue } from "./offline/sync";
import { dayKey, markDone } from "./planner";
import { exerciseBests, lastSession } from "./history";
import { applySet, cardioSetPrs, e1rm, isVolumePr, setPrs, type AnyPrType, type PrType } from "./prs";
import { cardioMinutes, elapsedSec, isCardio, minutesText, MAX_DISTANCE_KM, MAX_DURATION_SEC, pace } from "./cardio";
import { repRangeFrom } from "./routines";
import { getSettings } from "./settings";
import { NEXT_TARGETS_KEY, clearNextTargets, nextTargetFor } from "./nextTarget";

const KEY = "active";

export const getActive = () => db.active.get(KEY);

async function mutate(fn: (w: ActiveWorkout) => void) {
  await db.transaction("rw", db.active, async () => {
    const w = await db.active.get(KEY);
    if (!w) return;
    fn(w);
    await db.active.put(w);
  });
}

const blankSet = (prev?: ActiveSet): ActiveSet => ({
  id: uuid(),
  reps: prev?.reps ?? "",
  weight: prev?.weight ?? "",
  is_warmup: false,
  rir: null,
  done: false,
});

/** Cardio by id, or the user's own exercise saved as cardio (looked up on this device). */
const cardioExercise = async (exerciseId: string): Promise<boolean> =>
  isCardio(exerciseId, exerciseId.startsWith("custom-") ? (await db.custom_exercises.get(exerciseId))?.category : null);

/**
 * Exercise row pre-filled from last time (same number of sets, same weights/reps), or from the
 * target set with Use on a summary (lib/nextTarget.ts). With `repsFromLast` and no target given,
 * the target reps are those done last time, else 8-12.
 */
async function exerciseFromHistory(exerciseId: string, targetSets?: number, targetReps?: string, repsFromLast = false): Promise<ActiveExercise> {
  // Cardio starts with one empty set: last time shows in Previous, and a pre-filled
  // time would make the stopwatch carry on from it.
  // A routine's target is minutes, shown as the time box's placeholder, never pre-logged.
  if (await cardioExercise(exerciseId)) return { id: uuid(), exercise_id: exerciseId, sets: [blankSet()], ...(targetReps ? { target_reps: minutesText(cardioMinutes(targetReps)) } : {}) };
  const [last, stored, { suggestions }] = await Promise.all([lastSession(exerciseId), db.meta.get(NEXT_TARGETS_KEY), getSettings()]);
  const work = last?.sets.filter((s) => !s.is_warmup) ?? [];
  // With workout suggestions off, a target set earlier does not fill the workout either.
  const next = !suggestions ? null : nextTargetFor(stored?.value, exerciseId, last?.workout.ended_at ?? last?.workout.started_at);
  // A routine's set count still wins: the target only gives the weight and reps.
  const n = targetSets ?? next?.sets ?? (work.length || 3);
  const sets: ActiveSet[] = Array.from({ length: n }, (_, i) => {
    const p = next ?? work[i] ?? work[work.length - 1];
    return { ...blankSet(), reps: p?.reps ?? "", weight: p?.weight ?? "" };
  });
  const reps = targetReps ?? (repsFromLast ? repRangeFrom(work.map((s) => s.reps)) : undefined);
  return { id: uuid(), exercise_id: exerciseId, sets, ...(reps ? { target_reps: reps } : {}) };
}

export async function startWorkout(opts: {
  name?: string;
  routineId?: string;
  exercises?: { exercise_id: string; target_sets?: number; target_reps?: string }[];
} = {}) {
  const exercises = await Promise.all(
    (opts.exercises ?? []).map((e) => exerciseFromHistory(e.exercise_id, e.target_sets, e.target_reps)),
  );
  const w: ActiveWorkout = {
    key: KEY,
    id: uuid(),
    started_at: new Date().toISOString(),
    routine_id: opts.routineId ?? null,
    name: opts.name ?? null,
    exercises,
  };
  await db.active.put(w);
  return w;
}

/** Appends the exercises to the live workout; returns the new cards' ids. */
export async function addExercises(exerciseIds: string[]): Promise<string[]> {
  const rows = await Promise.all(exerciseIds.map((id) => exerciseFromHistory(id)));
  await mutate((w) => w.exercises.push(...rows));
  return rows.map((r) => r.id);
}

/**
 * True while the workout still holds sets that the catch-up addition `key` put in ("date|exercise id",
 * or "date|exercise id|replaced id" for a swapped-in part). Removing or swapping them all away frees it.
 */
export function isAdded(w: Pick<ActiveWorkout, "exercises" | "added_keys" | "added_sets">, key: string): boolean {
  const ids = w.added_sets?.[key];
  if (w.added_keys?.includes(key)) return !ids || w.exercises.some((e) => e.sets.some((s) => ids.includes(s.id)));
  // A workout begun before set ids were kept recorded a swapped-in pick without the replaced id.
  const short = key.split("|").slice(0, 2).join("|");
  return short !== key && !!w.added_keys?.includes(short) && !w.added_sets?.[short];
}

/**
 * Puts planned sets into the live workout: an exercise already in it gets that many more sets
 * (weight and reps copied from its last set, as Add set does; its target reps are kept), a new one is
 * appended with that many sets pre-filled from last time and target reps from last time, else 8-12. Each item's key is kept on the workout with the sets it
 * put in, and an item still there (isAdded) is skipped, so a repeat tap never adds the same sets twice.
 * Returns the number of sets added.
 */
export async function addPlannedSets(items: { key: string; exercise_id: string; sets: number }[]): Promise<number> {
  const w = await getActive();
  if (!w) return 0;
  const todo = items.filter((i) => !isAdded(w, i.key) && i.sets > 0);
  // Rows for exercises not in the workout yet are built first: they read history outside the transaction.
  const fresh = new Map(
    await Promise.all(
      todo.filter((i) => !w.exercises.some((e) => e.exercise_id === i.exercise_id)).map(async (i) => [i.key, await exerciseFromHistory(i.exercise_id, i.sets, undefined, true)] as const),
    ),
  );
  let added = 0;
  await mutate((cur) => {
    for (const i of todo) {
      if (isAdded(cur, i.key)) continue;
      const ex = cur.exercises.findLast((e) => e.exercise_id === i.exercise_id);
      const row = fresh.get(i.key);
      let put: ActiveSet[];
      if (ex) {
        const before = ex.sets.length;
        for (let n = 0; n < i.sets; n++) ex.sets.push(blankSet(ex.sets[ex.sets.length - 1]));
        put = ex.sets.slice(before);
      } else if (row) {
        cur.exercises.push(row);
        put = row.sets;
      } else continue; // The exercise was removed while the others were being read: not recorded, so a later tap adds it.
      added += put.length;
      cur.added_keys = [...new Set([...(cur.added_keys ?? []), i.key])];
      cur.added_sets = { ...cur.added_sets, [i.key]: put.map((s) => s.id) };
    }
  });
  return added;
}

export const removeExercise = (exId: string) =>
  mutate((w) => void (w.exercises = w.exercises.filter((e) => e.id !== exId)));

export const moveExercise = (exId: string, dir: -1 | 1) =>
  mutate((w) => {
    const i = w.exercises.findIndex((e) => e.id === exId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= w.exercises.length) return;
    [w.exercises[i], w.exercises[j]] = [w.exercises[j], w.exercises[i]];
  });

export const addSet = (exId: string) =>
  mutate((w) => {
    const ex = w.exercises.find((e) => e.id === exId);
    if (ex) ex.sets.push(blankSet(ex.sets[ex.sets.length - 1]));
  });

export const removeSet = (exId: string, setId: string) =>
  mutate((w) => {
    const ex = w.exercises.find((e) => e.id === exId);
    if (ex) ex.sets = ex.sets.filter((s) => s.id !== setId);
  });

export const updateSet = (exId: string, setId: string, patch: Partial<ActiveSet>) =>
  mutate((w) => {
    const s = w.exercises.find((e) => e.id === exId)?.sets.find((x) => x.id === setId);
    if (s) Object.assign(s, patch);
  });

/** The time a stopped stopwatch leaves on its set. */
const stopped = (s: ActiveSet, now: number) => {
  const sec = elapsedSec(s.timer_from!, now);
  s.duration_sec = sec || "";
  delete s.timer_from;
};

/**
 * Start the cardio stopwatch on a set, carrying on from any time already on it.
 * Only one runs at a time: a stopwatch running on another set is stopped first
 * (its time is kept, the set stays unticked). A ticked set cannot be started.
 */
export const startStopwatch = (exId: string, setId: string, now = Date.now()) =>
  mutate((w) => {
    const set = w.exercises.find((e) => e.id === exId)?.sets.find((s) => s.id === setId);
    if (!set || set.done || set.timer_from != null) return;
    for (const s of w.exercises.flatMap((e) => e.sets)) if (s.timer_from != null) stopped(s, now);
    set.timer_from = now - (Number(set.duration_sec) || 0) * 1000;
  });

/** Stop the stopwatch on a set and keep the time on it. */
export const stopStopwatch = (exId: string, setId: string, now = Date.now()) =>
  mutate((w) => {
    const set = w.exercises.find((e) => e.id === exId)?.sets.find((s) => s.id === setId);
    if (set?.timer_from != null) stopped(set, now);
  });

const num = (v: number | "" | undefined) => Number(v) || 0;

/** Tick a set done (or undo). Returns any PRs it set. Ticking stops a stopwatch running on it. */
export async function toggleSetDone(exId: string, setId: string, now = Date.now()): Promise<AnyPrType[]> {
  const w = await getActive();
  const ex = w?.exercises.find((e) => e.id === exId);
  const set = ex?.sets.find((s) => s.id === setId);
  if (!w || !ex || !set) return [];

  if (set.done) {
    await updateSet(exId, setId, { done: false, pr: undefined });
    return [];
  }

  if (await cardioExercise(ex.exercise_id)) {
    const duration = Math.min(MAX_DURATION_SEC, set.timer_from != null ? elapsedSec(set.timer_from, now) : num(set.duration_sec));
    const km = Math.min(MAX_DISTANCE_KM, num(set.distance_km));
    let prs: AnyPrType[] = [];
    if (!set.is_warmup && (duration > 0 || km > 0)) {
      const history = await exerciseBests(ex.exercise_id, w.id);
      let bests = history;
      for (const s of ex.sets) {
        if (s.done && s.id !== setId) bests = applySet(bests, { reps: 0, weight: 0, is_warmup: s.is_warmup, duration_sec: num(s.duration_sec), distance_km: num(s.distance_km) });
      }
      prs = cardioSetPrs({ reps: 0, weight: 0, duration_sec: duration, distance_km: km }, bests, history);
    }
    await mutate((cur) => {
      const s = cur.exercises.find((e) => e.id === exId)?.sets.find((x) => x.id === setId);
      if (!s) return;
      delete s.timer_from;
      Object.assign(s, { done: true, duration_sec: duration || "", distance_km: km || "", pr: prs.length ? prs : undefined });
    });
    return prs;
  }

  const reps = Number(set.reps) || 0;
  const weight = Number(set.weight) || 0;
  let prs: PrType[] = [];
  if (!set.is_warmup && reps > 0) {
    let bests = await exerciseBests(ex.exercise_id, w.id);
    const hadHistory = bests.weight > 0 || Object.keys(bests.repsAtWeight).length > 0;
    for (const s of ex.sets) {
      if (s.done && s.id !== setId) bests = applySet(bests, { reps: Number(s.reps) || 0, weight: Number(s.weight) || 0, rir: s.rir, is_warmup: s.is_warmup });
    }
    // No celebration for the very first time you log an exercise.
    prs = hadHistory ? setPrs({ reps, weight, rir: set.rir }, bests) : [];
    const doneSets = ex.sets.filter((s) => s.done || s.id === setId).map((s) => ({ reps: Number(s.reps) || 0, weight: Number(s.weight) || 0, is_warmup: s.is_warmup }));
    if (hadHistory && isVolumePr(doneSets, bests) && !ex.sets.some((s) => s.pr?.includes("volume"))) prs.push("volume");
  }
  await updateSet(exId, setId, { done: true, reps, weight, pr: prs.length ? prs : undefined });
  return prs;
}

export async function discardWorkout() {
  await db.active.delete(KEY);
}

/** The set a cardio stopwatch is running on, if any. */
export const runningStopwatch = (w: Pick<ActiveWorkout, "exercises">): { exId: string; setId: string } | null => {
  for (const e of w.exercises) for (const s of e.sets) if (s.timer_from != null) return { exId: e.id, setId: s.id };
  return null;
};

/** True when Finish at `now` would save the set a stopwatch is running on (it has at least 1 s, a distance or reps). */
export function stopwatchSetSaved(w: Pick<ActiveWorkout, "exercises">, now = Date.now()): boolean {
  for (const e of w.exercises)
    for (const s of e.sets)
      if (s.timer_from != null) return elapsedSec(s.timer_from, now) >= 1 || num(s.distance_km) > 0 || num(s.reps) > 0;
  return false;
}

/**
 * Persist the finished workout locally + queue for sync. Only ticked sets are
 * saved, plus the set a stopwatch is still running on: it is stopped and ticked
 * first (records included), since running it shows the set was done.
 */
export async function finishWorkout(notes?: string): Promise<string | null> {
  const running = runningStopwatch((await getActive()) ?? { exercises: [] });
  if (running) await toggleSetDone(running.exId, running.setId);
  const w = await getActive();
  if (!w) return null;
  const endedAt = new Date().toISOString();

  const workout = { id: w.id, started_at: w.started_at, ended_at: endedAt, notes: notes ?? w.name ?? null, routine_id: w.routine_id };
  const wes: { id: string; workout_id: string; exercise_id: string; position: number }[] = [];
  const sets: SetRow[] = [];
  const prs: Record<string, unknown>[] = [];

  w.exercises.forEach((ex) => {
    // A set counts when it has reps, or (cardio) a time or a distance.
    const done = ex.sets.filter((s) => s.done && (Number(s.reps) > 0 || num(s.duration_sec) > 0 || num(s.distance_km) > 0));
    if (!done.length) return;
    wes.push({ id: ex.id, workout_id: w.id, exercise_id: ex.exercise_id, position: wes.length });
    done.forEach((s, i) => {
      const duration = num(s.duration_sec);
      const km = num(s.distance_km);
      const row: SetRow = {
        id: s.id,
        workout_exercise_id: ex.id,
        set_no: i + 1,
        reps: num(s.reps),
        weight: Number(s.weight) || 0,
        is_warmup: s.is_warmup,
        rir: s.rir,
        completed_at: endedAt,
        // Only cardio sets name the new columns (see SetRow).
        ...(duration > 0 || km > 0 ? { duration_sec: duration || null, distance_km: km || null } : {}),
      };
      sets.push(row);
      for (const type of s.pr ?? []) {
        const cardio = type === "duration" || type === "distance" || type === "pace";
        prs.push({
          id: uuid(),
          exercise_id: ex.exercise_id,
          type,
          value:
            type === "weight" ? row.weight
            : type === "reps" ? row.reps
            : type === "e1rm" ? e1rm(row.weight, row.reps, row.rir)
            : type === "duration" ? duration
            : type === "distance" ? km
            : type === "pace" ? Math.round(pace(duration, km) * 10) / 10
            : 0,
          reps: cardio ? null : row.reps,
          weight: cardio ? null : row.weight,
          set_id: row.id,
          achieved_at: endedAt,
        });
      }
    });
  });

  // The workout and its outbox entries commit together, so a pull running at
  // the same time can never delete a finished workout that is not queued yet.
  await db.transaction("rw", [db.workouts, db.workout_exercises, db.sets, db.active, db.outbox, db.meta], async () => {
    if (wes.length) {
      await db.workouts.put(workout);
      await db.workout_exercises.bulkPut(wes);
      await db.sets.bulkPut(sets);
      await enqueue([
        { table: "workouts", op: "upsert", row: workout },
        ...wes.map((row) => ({ table: "workout_exercises" as const, op: "upsert" as const, row })),
        ...sets.map((row) => ({ table: "sets" as const, op: "upsert" as const, row })),
        ...prs.map((row) => ({ table: "personal_records" as const, op: "upsert" as const, row })),
      ]);
      // Logged: these lifts start from this session next time, not from a summary's Use.
      await clearNextTargets(wes.map((e) => e.exercise_id));
    }
    await db.active.delete(KEY);
  });
  if (!wes.length) return null;
  await markDone(dayKey(new Date(w.started_at)), w.id);
  return w.id;
}

// ---------- rest time per exercise (local; default 90s) ----------
export async function getRestSec(exerciseId: string): Promise<number> {
  const per = await db.meta.get(`rest:${exerciseId}`);
  if (typeof per?.value === "number") return per.value;
  const def = await db.meta.get("default_rest_sec");
  return typeof def?.value === "number" ? def.value : 90;
}

export async function setRestSec(exerciseId: string | null, sec: number) {
  await db.meta.put({ key: exerciseId ? `rest:${exerciseId}` : "default_rest_sec", value: sec });
}

/** Replace an exercise in the live workout, keeping any sets already ticked off. */
export async function swapExercise(exId: string, newExerciseId: string) {
  const before = (await getActive())?.exercises.find((e) => e.id === exId);
  if (!before) return;
  // Cardio time is never lost to a swap: a running stopwatch or an unticked time is ticked
  // first (records included), as Finish does, so it is kept with the other finished sets.
  if (await cardioExercise(before.exercise_id)) {
    const now = Date.now();
    for (const s of before.sets) {
      const timed = s.timer_from != null ? elapsedSec(s.timer_from, now) >= 1 : num(s.duration_sec) > 0;
      if (!s.done && timed) await toggleSetDone(exId, s.id, now);
    }
  }
  const w = await getActive();
  const ex = w?.exercises.find((e) => e.id === exId);
  if (!ex) return;
  const keep = ex.sets.filter((s) => s.done);
  // Minutes and a rep range do not carry over between cardio and strength.
  const target = isCardio(ex.exercise_id) === isCardio(newExerciseId) ? ex.target_reps : undefined;
  const fresh = await exerciseFromHistory(newExerciseId, Math.max(1, ex.sets.length - keep.length), target);
  await mutate((cur) => {
    const i = cur.exercises.findIndex((e) => e.id === exId);
    if (i < 0) return;
    if (keep.length > 0) {
      // Keep the finished sets under the old exercise, and add the new one after it.
      cur.exercises[i] = { ...ex, sets: keep };
      cur.exercises.splice(i + 1, 0, fresh);
    } else {
      cur.exercises[i] = fresh;
    }
  });
}
