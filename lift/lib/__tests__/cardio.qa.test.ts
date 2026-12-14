import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import {
  addExercises,
  addSet,
  finishWorkout,
  getActive,
  removeExercise,
  runningStopwatch,
  startStopwatch,
  startWorkout,
  stopStopwatch,
  swapExercise,
  toggleSetDone,
  updateSet,
} from "../workout";
import { exerciseBests, lastSession } from "../history";
import { MAX_DISTANCE_KM, MAX_DURATION_SEC, parseDuration } from "../cardio";
import { prsForNewSets, emptyBests, bestsFromHistory } from "../prs";
import { setFromRemote } from "../offline/sync";
import { periodStats } from "../progress";

// Independent QA for cardio logging and cardio PRs: edge cases the builder's tests do not cover.

const BIKE = "Recumbent_Bike";
const ROW = "Rowing_Stationary";
const SQUAT = "Barbell_Squat";
const NOW = Date.now();

const card = async (i = 0) => (await getActive())!.exercises[i];
const queued = async (table: string) => (await db.outbox.toArray()).filter((o) => o.table === table).map((o) => o.row as Record<string, unknown>);

/** One finished cardio session: each set is [seconds, km]. Returns PRs per set. */
async function session(sets: [number | "", number | ""][], id = BIKE) {
  await startWorkout();
  await addExercises([id]);
  const prs: string[][] = [];
  for (let i = 0; i < sets.length; i++) {
    if (i > 0) await addSet((await card()).id);
    const ex = await card();
    await updateSet(ex.id, ex.sets[i].id, { duration_sec: sets[i][0], distance_km: sets[i][1] });
    prs.push(await toggleSetDone(ex.id, ex.sets[i].id));
  }
  await finishWorkout();
  return prs;
}

/** A finished workout written straight to the store (an older client: cardio logged as kg and reps). */
async function seedOldKgReps(exerciseId: string, reps: number, weight: number, daysAgo = 7) {
  const at = new Date(NOW - daysAgo * 864e5).toISOString();
  const w = `w-old-${daysAgo}`;
  await db.workouts.put({ id: w, started_at: at, ended_at: at, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: `we-${w}`, workout_id: w, exercise_id: exerciseId, position: 0 });
  await db.sets.put({ id: `s-${w}`, workout_exercise_id: `we-${w}`, set_no: 1, reps, weight, is_warmup: false, rir: null, completed_at: at });
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("QA: swapping cardio and strength", () => {
  it("cardio with a ticked set and a running stopwatch -> strength -> cardio leaves no stray timer or cardio fields", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    let ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 600, distance_km: 2 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await addSet(ex.id);
    ex = await card();
    await startStopwatch(ex.id, ex.sets[1].id, NOW - 60_000);

    await swapExercise(ex.id, SQUAT);
    let w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([BIKE, SQUAT]);
    // The running stopwatch's time is not lost to the swap: its set is ticked and kept, as Finish does.
    expect(w.exercises[0].sets).toHaveLength(2);
    expect(w.exercises[0].sets[0]).toMatchObject({ done: true, duration_sec: 600, distance_km: 2 });
    expect(w.exercises[0].sets[1]).toMatchObject({ done: true });
    expect(w.exercises[0].sets[1].duration_sec).toBeGreaterThanOrEqual(60);
    expect(w.exercises[0].sets[1].timer_from).toBeUndefined();
    const strength = w.exercises[1];
    expect(strength.sets.length).toBeGreaterThanOrEqual(1);
    for (const s of strength.sets) {
      expect(s.duration_sec).toBeUndefined();
      expect(s.distance_km).toBeUndefined();
      expect(s.timer_from).toBeUndefined();
    }
    expect(runningStopwatch(w)).toBeNull();

    // And back again: the strength card (nothing ticked) becomes one empty cardio set.
    await swapExercise(strength.id, ROW);
    w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([BIKE, ROW]);
    expect(w.exercises[1].sets).toHaveLength(1);
    expect(w.exercises[1].sets[0]).toMatchObject({ reps: "", weight: "", done: false });

    await finishWorkout();
    const sets = (await lastSession(BIKE))!.sets;
    expect(sets.map((s) => s.distance_km)).toEqual([2, null]);
    expect(sets[0].duration_sec).toBe(600);
    expect(sets[1].duration_sec).toBeGreaterThanOrEqual(60);
    expect(await lastSession(ROW)).toBeUndefined();
  });

  it("strength with ticked sets -> cardio keeps the strength sets as they were", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { weight: 100, reps: 5 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await swapExercise(ex.id, BIKE);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual([SQUAT, BIKE]);
    expect(w.exercises[1].sets).toHaveLength(1);
    await finishWorkout();
    const squat = (await lastSession(SQUAT))!.sets;
    expect(squat).toHaveLength(1);
    expect(squat[0]).not.toHaveProperty("duration_sec");
  });

  it("removing the card with the running stopwatch leaves nothing running", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }, { exercise_id: ROW }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, NOW - 5_000);
    await removeExercise(ex.id);
    expect(runningStopwatch((await getActive())!)).toBeNull();
    expect(await finishWorkout()).toBeNull();
  });
});

describe("QA: stopwatch edge cases", () => {
  it("a clock moved backwards (start in the future) never gives a negative time", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, NOW + 60_000);
    await stopStopwatch(ex.id, ex.sets[0].id, NOW);
    const s = (await card()).sets[0];
    expect(s.duration_sec).toBe("");
    expect(s.timer_from).toBeUndefined();
  });

  it("left running for two days stops at 23:59:59, on stop, on tick and on finish", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, NOW - 2 * 864e5);
    await finishWorkout();
    expect((await lastSession(BIKE))!.sets[0].duration_sec).toBe(MAX_DURATION_SEC);
  });

  it("survives a reload: the stored start time is all the state there is", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, NOW);
    // "Reload": read the active workout back from IndexedDB with no in-memory state.
    const stored = (await db.active.get("active"))!;
    expect(stored.exercises[0].sets[0].timer_from).toBe(NOW);
    await toggleSetDone(ex.id, ex.sets[0].id, NOW + 125_400);
    expect((await card()).sets[0]).toMatchObject({ done: true, duration_sec: 125 });
  });

  it("ticking another set leaves the running stopwatch alone; finish ticks the running one with records", async () => {
    await session([[1200, 4]]);
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    let ex = await card();
    await addSet(ex.id);
    ex = await card();
    await startStopwatch(ex.id, ex.sets[1].id, Date.now() - 1500_000); // 25:00, longer than 20:00
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 300, distance_km: 1 });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual([]); // 5:00/km vs 5:00/km: equal, so not faster
    expect(runningStopwatch((await getActive())!)).toEqual({ exId: ex.id, setId: ex.sets[1].id });
    await finishWorkout();
    const sets = (await lastSession(BIKE))!.sets;
    expect(sets).toHaveLength(2);
    expect(sets[1].duration_sec).toBeGreaterThanOrEqual(1500);
    const types = (await queued("personal_records")).map((r) => r.type);
    expect(types).toContain("duration");
  });

  it("finishing with a stopwatch just started and nothing else saves nothing", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await startStopwatch(ex.id, ex.sets[0].id, Date.now());
    expect(await finishWorkout()).toBeNull();
    expect(await getActive()).toBeUndefined();
  });

  it("typed time and km over the limits are capped when ticked", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 999_999, distance_km: 5000 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await finishWorkout();
    const s = (await lastSession(BIKE))!.sets[0];
    expect(s.duration_sec).toBe(MAX_DURATION_SEC);
    expect(s.distance_km).toBe(MAX_DISTANCE_KM);
  });

  it("undo then re-tick does not double the records", async () => {
    await session([[1200, 4]]);
    await startWorkout({ exercises: [{ exercise_id: BIKE }] });
    const ex = await card();
    await updateSet(ex.id, ex.sets[0].id, { duration_sec: 1300 });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual(["duration"]);
    await toggleSetDone(ex.id, ex.sets[0].id);
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual(["duration"]);
    await finishWorkout();
    expect((await queued("personal_records")).filter((r) => r.type === "duration")).toHaveLength(1);
  });
});

describe("QA: typed times", () => {
  it.each([
    ["59:59", 3599],
    ["23:59:59", 86399],
    ["100:00", 6000],
    ["000000", 0],
    ["0:00", 0],
    ["5", 5],
    ["235959", 86399],
  ])("%s reads as %i seconds", (t, sec) => expect(parseDuration(t)).toBe(sec));

  it.each(["24:00:00", "1:60", "1:60:00", ":30", "1::0", "20:", "-5", "1.5", "abc", "1234567", "240000"])("%s is rejected", (t) =>
    expect(parseDuration(t)).toBeNull(),
  );
});

describe("QA: older cardio logged as kg and reps", () => {
  it("is not a cardio baseline: the first time-based session sets no record, the next one does", async () => {
    await seedOldKgReps(ROW, 20, 0, 14);
    expect(await session([[900, 3]], ROW)).toEqual([[]]);
    expect(await session([[1000, 3.5]], ROW)).toEqual([["duration", "distance", "pace"]]);
    // The old kg/reps record is still a strength best.
    const b = await exerciseBests(ROW);
    expect(Object.keys(b.repsAtWeight)).toEqual(["0"]);
    expect(b.repsAtWeight["0"]).toBe(20);
  });

  it("an old kg/reps history does not turn a new time-based set into a strength record", async () => {
    await seedOldKgReps(ROW, 10, 50);
    const prs = prsForNewSets([{ reps: 0, weight: 0, duration_sec: 600 }], await exerciseBests(ROW), true);
    expect(prs).toEqual([[]]);
  });
});

describe("QA: routines with cardio", () => {
  it("a routine mixing cardio and strength: cardio gets one empty set, strength its targets, both save", async () => {
    await startWorkout({
      routineId: "r1",
      exercises: [
        { exercise_id: BIKE, target_sets: 3, target_reps: "8-12" },
        { exercise_id: SQUAT, target_sets: 2, target_reps: "5" },
      ],
    });
    const w = (await getActive())!;
    expect(w.exercises[0].sets).toHaveLength(1);
    expect(w.exercises[1].sets).toHaveLength(2);
    await updateSet(w.exercises[0].id, w.exercises[0].sets[0].id, { duration_sec: 600 });
    await toggleSetDone(w.exercises[0].id, w.exercises[0].sets[0].id);
    await updateSet(w.exercises[1].id, w.exercises[1].sets[0].id, { weight: 80, reps: 5 });
    await toggleSetDone(w.exercises[1].id, w.exercises[1].sets[0].id);
    const id = await finishWorkout();
    expect(id).toBeTruthy();
    expect((await db.workouts.get(id!))!.routine_id).toBe("r1");
    expect((await lastSession(BIKE))!.sets[0]).toMatchObject({ reps: 0, weight: 0, duration_sec: 600, distance_km: null });
  });
});

describe("QA: pace and baselines", () => {
  it("history under 1 km gives no pace baseline; distance still has one", () => {
    const b = bestsFromHistory([[{ reps: 0, weight: 0, duration_sec: 180, distance_km: 0.5 }]]);
    expect(b.pace ?? 0).toBe(0);
    expect(prsForNewSets([{ reps: 0, weight: 0, duration_sec: 600, distance_km: 2 }], b, true)).toEqual([["duration", "distance"]]);
  });

  it("an equal pace or time is not a record", () => {
    const b = bestsFromHistory([[{ reps: 0, weight: 0, duration_sec: 1200, distance_km: 4 }]]);
    expect(prsForNewSets([{ reps: 0, weight: 0, duration_sec: 1200, distance_km: 4 }], b, true)).toEqual([[]]);
  });

  it("emptyBests: no cardio record on the first session, even with several sets", () => {
    expect(
      prsForNewSets(
        [
          { reps: 0, weight: 0, duration_sec: 600, distance_km: 2 },
          { reps: 0, weight: 0, duration_sec: 900, distance_km: 3 },
        ],
        emptyBests(),
        false,
      ),
    ).toEqual([[], []]);
  });
});

describe("QA: pulled sets and weekly goals", () => {
  it("setFromRemote reads numeric strings and drops empty cardio fields", () => {
    const base = { id: "s", workout_exercise_id: "we", set_no: 1, reps: 0, is_warmup: false, rir: null, completed_at: "x" };
    expect(setFromRemote({ ...base, weight: "0" as unknown as number, duration_sec: 600, distance_km: "6.20" as unknown as number })).toMatchObject({ weight: 0, duration_sec: 600, distance_km: 6.2 });
    const strength = setFromRemote({ ...base, reps: 5, weight: 100, duration_sec: null, distance_km: null });
    expect(strength).not.toHaveProperty("duration_sec");
    expect(strength).not.toHaveProperty("distance_km");
    const zero = setFromRemote({ ...base, weight: 0, duration_sec: 0, distance_km: "0" as unknown as number });
    expect(zero).not.toHaveProperty("duration_sec");
  });

  it("cardio sets are not credited to muscles; old kg/reps cardio and strength still are", () => {
    const w = {
      started_at: new Date(NOW).toISOString(), ended_at: new Date(NOW).toISOString(), volume: 500,
      exercises: [
        { exercise_id: BIKE, sets: [{ reps: 0, weight: 0, duration_sec: 600 }, { reps: 20, weight: 0 }] },
        { exercise_id: SQUAT, sets: [{ reps: 5, weight: 100 }] },
      ],
    };
    const stats = periodStats([w] as never, new Date(NOW - 864e5), new Date(NOW + 864e5), () => ["quads"]);
    expect(stats.sets_by_muscle.quads).toBe(2);
  });
});
