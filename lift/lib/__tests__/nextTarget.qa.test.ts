import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, LEGACY_NEXT_TARGETS_KEY } from "../offline/db";
import { ACCOUNT_META_KEYS } from "../offline/owner";
import { clearNextTargets, nextTargetFor, nextTargetMap, setNextTarget, undoNextTarget } from "../nextTarget";
import { addExercises, finishWorkout, getActive, startWorkout, toggleSetDone, updateSet } from "../workout";

const SQUAT = "Barbell_Squat";
const DL = "Deadlift";
const T = { sets: 3, reps: 8, weight: 55, reason: "r" };
const stored = async () => (await nextTargetMap()) as Record<string, { set_at: string }>;
/** Stores `target` for the lift as-is, as a bad row from an older app or a corrupt store would be. */
const putRaw = (exerciseId: string, target: unknown) => db.next_targets.put({ exercise_id: exerciseId, target: target as never, updated_at: new Date().toISOString() });
const prefill = async () => (await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.map((s) => [s.weight, s.reps])]);
const later = () => new Date(Date.now() + 5000);

/** Logs one ticked set for each lift in one finished workout. */
async function log(lifts: string[], w = 60, r = 10) {
  await startWorkout();
  await addExercises(lifts);
  const act = (await getActive())!;
  for (const ex of act.exercises) {
    await updateSet(ex.id, ex.sets[0].id, { weight: w, reps: r });
    await toggleSetDone(ex.id, ex.sets[0].id);
  }
  return finishWorkout();
}

/** A session of the lift in history that started at `at`, as if synced from another device. */
async function remoteSession(exerciseId: string, at: string, weight: number, reps: number) {
  const wid = `w-${at}`;
  await db.workouts.put({ id: wid, started_at: at, ended_at: at, name: null, routine_id: null, notes: null } as never);
  await db.workout_exercises.put({ id: `we-${at}`, workout_id: wid, exercise_id: exerciseId, position: 0 } as never);
  await db.sets.put({ id: `s-${at}`, workout_exercise_id: `we-${at}`, set_no: 1, reps, weight, is_warmup: false, done: true } as never);
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("stale target", () => {
  it("a session pulled from another device after Use makes the target stale at the next start", async () => {
    await log([SQUAT]);
    await setNextTarget(SQUAT, T, new Date());
    await remoteSession(SQUAT, later().toISOString(), 70, 6);
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    expect(await prefill()).toEqual([[SQUAT, [[70, 6]]]]);
  });

  it("an older session synced in later does not hide a target set after it", async () => {
    await setNextTarget(SQUAT, T, new Date());
    await remoteSession(SQUAT, "2020-01-01T00:00:00.000Z", 70, 6);
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    expect(await prefill()).toEqual([[SQUAT, [[55, 8], [55, 8], [55, 8]]]]);
  });

  it("a target with no history at all is used", async () => {
    await setNextTarget(SQUAT, T);
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    expect(await prefill()).toEqual([[SQUAT, [[55, 8], [55, 8], [55, 8]]]]);
  });

  it("logging the lift then using again gives the new target to the following workout only", async () => {
    await setNextTarget(SQUAT, T);
    await log([SQUAT]);
    expect(await stored()).toEqual({});
    await setNextTarget(SQUAT, { ...T, weight: 50 }, later());
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    expect(await prefill()).toEqual([[SQUAT, [[50, 8], [50, 8], [50, 8]]]]);
  });
});

describe("two lifts", () => {
  it("a workout logging one lift leaves the other's target alone", async () => {
    await setNextTarget(SQUAT, T);
    await setNextTarget(DL, { ...T, weight: 100 });
    await log([SQUAT]);
    expect(Object.keys((await stored())!)).toEqual([DL]);
  });

  it("a lift added to the workout but never ticked keeps its target", async () => {
    await setNextTarget(SQUAT, T);
    await setNextTarget(DL, { ...T, weight: 100 });
    await startWorkout();
    await addExercises([SQUAT, DL]);
    const act = (await getActive())!;
    const sq = act.exercises[0];
    await updateSet(sq.id, sq.sets[0].id, { weight: 55, reps: 8 });
    await toggleSetDone(sq.id, sq.sets[0].id);
    await finishWorkout();
    expect(Object.keys((await stored())!)).toEqual([DL]);
  });

  it("Use on two lifts at once keeps both", async () => {
    await Promise.all([setNextTarget(SQUAT, T), setNextTarget(DL, T), setNextTarget("Bench", T)]);
    expect(Object.keys((await stored())!).sort()).toEqual(["Bench", DL, SQUAT].sort());
  });

  it("each lift is prefilled from its own target", async () => {
    await setNextTarget(SQUAT, T);
    await setNextTarget(DL, { sets: 2, reps: 5, weight: 100, reason: "r" });
    await startWorkout({ exercises: [{ exercise_id: SQUAT }, { exercise_id: DL }] });
    expect(await prefill()).toEqual([[SQUAT, [[55, 8], [55, 8], [55, 8]]], [DL, [[100, 5], [100, 5]]]]);
  });
});

describe("Use twice and Undo", () => {
  it("the second Use wins, and Undo of the first leaves it", async () => {
    const a = await setNextTarget(SQUAT, T, new Date(Date.now()));
    const b = await setNextTarget(SQUAT, { ...T, weight: 50 }, new Date(Date.now() + 10));
    await undoNextTarget(SQUAT, a.set_at);
    expect((await stored())![SQUAT]).toEqual(b);
  });

  it("Undo after the workout logged the lift (target already gone) is a no-op", async () => {
    const a = await setNextTarget(SQUAT, T);
    await log([SQUAT]);
    await undoNextTarget(SQUAT, a.set_at);
    expect(await stored()).toEqual({});
  });

  it("Undo of one lift leaves the other", async () => {
    const a = await setNextTarget(SQUAT, T, new Date(Date.now()));
    await setNextTarget(DL, T, new Date(Date.now() + 10));
    await undoNextTarget(SQUAT, a.set_at);
    expect(Object.keys((await stored())!)).toEqual([DL]);
  });

  it("two Uses in the same millisecond with different values: Undo of the first must not drop the second", async () => {
    const now = new Date();
    const a = await setNextTarget(SQUAT, T, now);
    const b = await setNextTarget(SQUAT, { ...T, weight: 50 }, now);
    await undoNextTarget(SQUAT, a.set_at);
    expect((await stored())![SQUAT]).toEqual(b);
  });
});

describe("cardio", () => {
  it("a stored target never reaches a cardio card", async () => {
    const cardio = "Jogging_Treadmill";
    await setNextTarget(cardio, T);
    await startWorkout({ exercises: [{ exercise_id: cardio }] });
    const ex = (await getActive())!.exercises[0];
    expect(ex.sets).toHaveLength(1);
    expect(ex.sets[0].weight).toBe("");
    expect(ex.sets[0].reps).toBe("");
  });
});

describe("suggestions turned off", () => {
  it("a target kept from before does not fill the workout when workout suggestions are off", async () => {
    await db.meta.put({ key: "settings", value: { suggestions: false } });
    await setNextTarget(SQUAT, T);
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    const [, sets] = (await prefill())[0] as [string, [unknown, unknown][]];
    expect(sets).not.toEqual([[55, 8], [55, 8], [55, 8]]);
  });
});

describe("bad stored values", () => {
  it("falls back to last time for every malformed shape", async () => {
    await log([SQUAT], 60, 10);
    const ok = { ...T, set_at: later().toISOString() };
    const bads: unknown[] = [
      { ...ok, weight: "55" },
      { ...ok, weight: NaN },
      { ...ok, weight: Infinity },
      { ...ok, reps: 0 },
      { ...ok, sets: 0 },
      { ...ok, sets: null },
      { ...ok, set_at: 123 },
      { ...ok, reason: undefined },
      "55",
      null,
      [],
    ];
    for (const bad of bads) {
      await putRaw(SQUAT, bad);
      await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
      const sets = ((await prefill())[0] as [string, unknown[]])[1];
      expect(sets, JSON.stringify(bad)).toEqual([[60, 10]]);
    }
  });

  it("a stored target that is an array, a string, null (cleared) or a number is ignored by the workout and replaced by Use", async () => {
    for (const v of [[], "x", null, 5]) {
      await putRaw(SQUAT, v);
      await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
      expect(((await prefill())[0] as [string, unknown[]])[1]).toHaveLength(3);
      await setNextTarget(SQUAT, T);
      expect(Object.keys((await stored())!)).toEqual([SQUAT]);
      expect(nextTargetFor(await stored(), SQUAT, undefined)).toMatchObject(T);
    }
  });

  it("a meta value left by an older app is never read", async () => {
    await db.meta.put({ key: LEGACY_NEXT_TARGETS_KEY, value: { [SQUAT]: { ...T, set_at: new Date().toISOString() } } });
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    expect(((await prefill())[0] as [string, unknown[]])[1]).toEqual([["", ""], ["", ""], ["", ""]]);
  });

  it("a target with fractional sets still gives a whole number of rows", async () => {
    await putRaw(SQUAT, { ...T, sets: 2.5, set_at: new Date().toISOString() });
    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    const n = ((await prefill())[0] as [string, unknown[]])[1].length;
    expect(Number.isInteger(n)).toBe(true);
  });

  it("an absurd set count does not break starting the workout", async () => {
    await putRaw(SQUAT, { ...T, sets: 2 ** 32, set_at: new Date().toISOString() });
    await expect(startWorkout({ exercises: [{ exercise_id: SQUAT }] })).resolves.toBeTruthy();
  });

  it("an unparseable set_at does not hide or crash", () => {
    const map = { l: { ...T, set_at: "garbage" } };
    expect(() => nextTargetFor(map, "l", "2026-01-01T00:00:00Z")).not.toThrow();
  });

  it("exercise ids named like Object members are safe", async () => {
    for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(nextTargetFor({}, id, undefined)).toBeNull();
    }
    await setNextTarget("__proto__", T);
    expect(Object.getPrototypeOf(await stored())).toBe(Object.prototype);
    expect(nextTargetFor(await stored(), "__proto__", undefined)).toMatchObject(T);
    await clearNextTargets(["__proto__"]);
    expect(Object.keys((await stored())!)).toEqual([]);
  });
});

describe("a routine whose set count differs", () => {
  it("more routine sets than the target: every row gets the target weight and reps", async () => {
    await setNextTarget(SQUAT, T);
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 5, target_reps: "8-12" }] });
    expect(await prefill()).toEqual([[SQUAT, Array(5).fill([55, 8])]]);
  });

  it("fewer routine sets than the target", async () => {
    await setNextTarget(SQUAT, { ...T, sets: 4 });
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 1 }] });
    expect(await prefill()).toEqual([[SQUAT, [[55, 8]]]]);
  });

  it("a target weight of 0 (bodyweight) is kept, not treated as empty", async () => {
    await setNextTarget("Pull_Up", { sets: 3, reps: 6, weight: 0, reason: "r" });
    await startWorkout({ exercises: [{ exercise_id: "Pull_Up" }] });
    expect(await prefill()).toEqual([["Pull_Up", Array(3).fill([0, 6])]]);
  });
});

describe("account data", () => {
  it("next_targets is wiped with the account's other meta", () => {
    expect(ACCOUNT_META_KEYS).toContain(LEGACY_NEXT_TARGETS_KEY);
  });

  it("offline with no Supabase: Use, Undo and a logged workout all work and stay queued", async () => {
    const a = await setNextTarget(SQUAT, T);
    await undoNextTarget(SQUAT, a.set_at);
    await setNextTarget(SQUAT, T, later());
    await log([SQUAT]);
    expect(await stored()).toEqual({});
    expect((await db.outbox.toArray()).filter((o) => o.table === "next_targets")).toHaveLength(4);
  });
});
