import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import {
  addExercises,
  addSet,
  finishWorkout,
  getActive,
  runningStopwatch,
  startStopwatch,
  startWorkout,
  stopStopwatch,
  stopwatchSetSaved,
  swapExercise,
  toggleSetDone,
  updateSet,
} from "../workout";
import { lastSession } from "../history";

const BIKE = "Recumbent_Bike";
const RUN = "Running_Treadmill";
const SQUAT = "Barbell_Squat";
const T0 = 1_800_000_000_000;

const card = async (i = 0) => (await getActive())!.exercises[i];

/** One cardio session: each set is [seconds, km]. Returns the PRs per set and the workout id. */
async function logCardio(sets: [number | "", number | ""][], id = BIKE) {
  await startWorkout();
  await addExercises([id]);
  const prs: string[][] = [];
  for (let i = 0; i < sets.length; i++) {
    if (i > 0) await addSet((await card()).id);
    const ex = await card();
    await updateSet(ex.id, ex.sets[i].id, { duration_sec: sets[i][0], distance_km: sets[i][1] });
    prs.push(await toggleSetDone(ex.id, ex.sets[i].id));
  }
  return { prs, id: await finishWorkout() };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("cardio card", () => {
  it("starts with one empty set, even after a session or from a routine", async () => {
    await logCardio([[1200, 6.2], [600, 3]]);
    await startWorkout({ exercises: [{ exercise_id: BIKE, target_sets: 3 }] });
    const ex = await card();
    expect(ex.sets).toHaveLength(1);
    expect(ex.sets[0]).toMatchObject({ reps: "", weight: "", done: false });
    expect(ex.sets[0].duration_sec).toBeUndefined();
  });

  it("strength cards still pre-fill from last time (regression)", async () => {
    await startWorkout();
    await addExercises([SQUAT]);
    const ex = await card();
    expect(ex.sets).toHaveLength(3);
  });

  it("a swap to cardio gets one set", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    await swapExercise((await card()).id, RUN);
    expect((await card()).sets).toHaveLength(1);
  });
});

describe("swap from a cardio exercise", () => {
  it("keeps a running stopwatch's time as a ticked set under the old exercise", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, Date.now() - 60_000);
    await swapExercise(ex.id, RUN);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([BIKE, RUN]);
    expect(w.exercises[0].sets).toHaveLength(1);
    expect(w.exercises[0].sets[0]).toMatchObject({ done: true });
    expect(w.exercises[0].sets[0].duration_sec).toBeGreaterThanOrEqual(60);
    expect(w.exercises[0].sets[0].timer_from).toBeUndefined();
    expect(runningStopwatch(w)).toBeNull();
  });

  it("keeps an unticked time too, and drops an empty set or a stopwatch under 1 s", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    let ex = await card();
    await addSet(ex.id);
    await addSet(ex.id);
    ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 300 });
    await startStopwatch(ex.id, ex.sets[2].id, Date.now());
    await swapExercise(ex.id, SQUAT);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([BIKE, SQUAT]);
    expect(w.exercises[0].sets.map((s) => [s.id, s.done, s.duration_sec])).toEqual([[ex.sets[0].id, true, 300]]);
    expect(runningStopwatch(w)).toBeNull();
  });

  it("a strength swap is unchanged: unticked sets are replaced (regression)", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { weight: 60, reps: 5 });
    await swapExercise(ex.id, "Barbell_Deadlift");
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual(["Barbell_Deadlift"]);
  });
});

describe("stopwatchSetSaved", () => {
  it("is true when a running stopwatch has at least 1 s, a distance or reps", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    expect(stopwatchSetSaved((await getActive())!, T0)).toBe(false); // none running
    await startStopwatch(ex.id, ex.sets[0].id, T0);
    expect(stopwatchSetSaved((await getActive())!, T0 + 999)).toBe(false);
    expect(stopwatchSetSaved((await getActive())!, T0 + 1000)).toBe(true);
    await updateSet(ex.id, ex.sets[0].id, { distance_km: 1 });
    expect(stopwatchSetSaved((await getActive())!, T0 + 10)).toBe(true);
  });

  it("finishing with a stopwatch under 1 s and nothing else on the set saves nothing", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, Date.now() + 5000);
    expect(await finishWorkout()).toBeNull();
    expect(await lastSession(BIKE)).toBeUndefined();
  });
});

describe("stopwatch", () => {
  it("is timestamp-based: stop fills the time from the start time", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, T0);
    expect((await card()).sets[0].timer_from).toBe(T0);
    // A reload or a locked phone loses nothing: the start time is stored.
    await stopStopwatch(ex.id, ex.sets[0].id, T0 + 754_400);
    const s = (await card()).sets[0];
    expect(s.duration_sec).toBe(754);
    expect(s.timer_from).toBeUndefined();
    expect(s.done).toBe(false);
  });

  it("starting again carries on from the time already on the set", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 300 });
    await startStopwatch(ex.id, ex.sets[0].id, T0);
    await stopStopwatch(ex.id, ex.sets[0].id, T0 + 60_000);
    expect((await card()).sets[0].duration_sec).toBe(360);
  });

  it("only one runs at a time: starting another stops the first and keeps its time", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }, { exercise_id: RUN }] });
    const bike = await card(0);
    const run = await card(1);
    await startStopwatch(bike.id, bike.sets[0].id, T0);
    await startStopwatch(run.id, run.sets[0].id, T0 + 120_000);
    const w = (await getActive())!;
    expect(w.exercises[0].sets[0]).toMatchObject({ duration_sec: 120, done: false });
    expect(w.exercises[0].sets[0].timer_from).toBeUndefined();
    expect(w.exercises[1].sets[0].timer_from).toBe(T0 + 120_000);
    expect(runningStopwatch(w)).toEqual({ exId: run.id, setId: run.sets[0].id });
  });

  it("does not start on a ticked set, and a second start keeps the first start time", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, T0);
    await startStopwatch(ex.id, ex.sets[0].id, T0 + 5000);
    expect((await card()).sets[0].timer_from).toBe(T0);
    await toggleSetDone(ex.id, ex.sets[0].id, T0 + 10_000);
    await startStopwatch(ex.id, ex.sets[0].id, T0 + 20_000);
    expect((await card()).sets[0].timer_from).toBeUndefined();
  });

  it("stop on a set that is not running changes nothing", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 90 });
    await stopStopwatch(ex.id, ex.sets[0].id, T0);
    expect((await card()).sets[0].duration_sec).toBe(90);
  });

  it("ticking a running set stops it and keeps the time", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, T0);
    await toggleSetDone(ex.id, ex.sets[0].id, T0 + 1_200_000);
    const s = (await card()).sets[0];
    expect(s).toMatchObject({ done: true, duration_sec: 1200 });
    expect(s.timer_from).toBeUndefined();
  });

  it("finishing with a stopwatch running stops it and saves its set", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { distance_km: 3 });
    await startStopwatch(ex.id, ex.sets[0].id, Date.now() - 900_000);
    const id = await finishWorkout();
    expect(id).toBeTruthy();
    const last = await lastSession(BIKE);
    expect(last?.sets).toHaveLength(1);
    expect(last!.sets[0].duration_sec).toBeGreaterThanOrEqual(900);
    expect(last!.sets[0].distance_km).toBe(3);
  });
});

describe("finishWorkout with cardio", () => {
  it("keeps cardio sets with a time or a distance (reps 0) and drops empty ones", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    let ex = await card();
    await addSet(ex.id);
    await addSet(ex.id);
    ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 1200 });
    await updateSet(ex.id, ex.sets[1].id, { distance_km: 2.5 });
    for (const s of ex.sets) await toggleSetDone(ex.id, s.id);
    await finishWorkout();
    const sets = (await lastSession(BIKE))!.sets;
    expect(sets.map((s) => [s.reps, s.weight, s.duration_sec, s.distance_km])).toEqual([
      [0, 0, 1200, null],
      [0, 0, null, 2.5],
    ]);
    const queued = (await db.outbox.toArray()).filter((o) => o.table === "sets").map((o) => o.row);
    expect(queued).toHaveLength(2);
    expect(queued[0]).toMatchObject({ duration_sec: 1200, distance_km: null, reps: 0, weight: 0 });
  });

  it("strength sets are saved as before, without the cardio fields (regression)", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { weight: 60, reps: 10 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await toggleSetDone(ex.id, ex.sets[1].id); // reps empty: dropped
    await finishWorkout();
    const sets = (await lastSession(SQUAT))!.sets;
    expect(sets).toHaveLength(1);
    expect(Object.keys(sets[0]).sort()).toEqual(["completed_at", "id", "is_warmup", "reps", "rir", "set_no", "weight", "workout_exercise_id"]);
  });

  it("an older cardio set logged as kg and reps is still saved", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { reps: 20, weight: 0 });
    // Ticked without the cardio path (as a quick log or an older workout would have).
    await updateSet(ex.id, ex.sets[0].id, { done: true });
    await finishWorkout();
    const sets = (await lastSession(BIKE))!.sets;
    expect(sets.map((s) => [s.reps, s.duration_sec])).toEqual([[20, undefined]]);
  });
});

describe("cardio PRs", () => {
  it("the first session sets the baseline with no PR", async () => {
    const { prs } = await logCardio([[1200, 4], [1500, 5]]);
    expect(prs).toEqual([[], []]);
  });

  it("later sessions earn longest time, longest distance and best pace, and queue the records", async () => {
    await logCardio([[1200, 4]]);
    const { prs } = await logCardio([[1500, 5.5], [1600, 5]]);
    expect(prs).toEqual([["duration", "distance", "pace"], ["duration"]]);
    const records = (await db.outbox.toArray()).filter((o) => o.table === "personal_records").map((o) => o.row);
    expect(records.map((r) => [r.type, r.value, r.reps, r.weight])).toEqual([
      ["duration", 1500, null, null],
      ["distance", 5.5, null, null],
      ["pace", 272.7, null, null],
      ["duration", 1600, null, null],
    ]);
  });

  it("an undone tick clears its records; a warm-up earns none", async () => {
    await logCardio([[1200, 4]]);
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 2000, is_warmup: true });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual([]);
    await toggleSetDone(ex.id, ex.sets[0].id);
    expect((await card()).sets[0]).toMatchObject({ done: false, pr: undefined });
  });

  it("strength PRs are unchanged (regression)", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    let ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { weight: 60, reps: 10 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await finishWorkout();
    await startWorkout();
    await addExercises([SQUAT]);
    ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { weight: 62.5 });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual(["weight", "e1rm", "volume"]);
  });
});

describe("the user's own exercise saved as cardio", () => {
  const MINE = "custom-rower";
  const LIFT = "custom-lift";
  const own = (id: string, category: string) =>
    db.custom_exercises.put({ id, name: id, muscle_groups: ["Back"], secondary_groups: [], equipment: "Machine/Cable", category, mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "", custom: true });

  beforeEach(async () => {
    await own(MINE, "cardio");
    await own(LIFT, "strength");
  });

  it("starts with one empty set, like built-in cardio, even after a session", async () => {
    await logCardio([[1200, 5]], MINE);
    await startWorkout({ exercises: [{ exercise_id: MINE, target_sets: 3 }] });
    expect((await card()).sets).toHaveLength(1);
  });

  it("ticking saves time and distance, with time and distance records", async () => {
    const first = await logCardio([[600, 2]], MINE);
    expect(first.prs).toEqual([[]]);
    const second = await logCardio([[1200, 5]], MINE);
    expect(second.prs[0]).toEqual(expect.arrayContaining(["duration", "distance"]));
    const last = await lastSession(MINE);
    expect(last?.sets[0]).toMatchObject({ duration_sec: 1200, distance_km: 5 });
  });

  it("a running stopwatch is kept when it is swapped away", async () => {
    await startWorkout({ exercises: [{ exercise_id: MINE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, Date.now() - 60_000);
    await swapExercise(ex.id, SQUAT);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([MINE, SQUAT]);
    expect(w.exercises[0].sets[0].duration_sec).toBeGreaterThanOrEqual(60);
  });

  it("an own exercise saved as strength still pre-fills three sets (regression)", async () => {
    await startWorkout({ exercises: [{ exercise_id: LIFT }] });
    expect((await card()).sets).toHaveLength(3);
  });

  it("an own exercise that is gone from this device is treated as strength", async () => {
    await startWorkout({ exercises: [{ exercise_id: "custom-gone" }] });
    expect((await card()).sets).toHaveLength(3);
  });
});
