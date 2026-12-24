import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, LEGACY_NEXT_TARGETS_KEY } from "../offline/db";
import { deleteWorkout } from "../offline/sync";
import { addExercises, addPlannedSets, discardWorkout, finishWorkout, getActive, isAdded, removeExercise, removeSet, startWorkout, swapExercise, toggleSetDone, updateSet } from "../workout";
import { lastSession } from "../history";
import { lastRepsTarget } from "../routines";
import { nextTargetMap, setNextTarget } from "../nextTarget";

const SQUAT = "Barbell_Squat";

async function logSets(sets: [number, number][], tickAll = true) {
  await startWorkout();
  await addExercises([SQUAT]);
  let w = (await getActive())!;
  const ex = w.exercises[0];
  // make the row match the requested number of sets
  while (ex.sets.length > sets.length) ex.sets.pop();
  await db.active.put(w);
  const prs: string[][] = [];
  for (let i = 0; i < sets.length; i++) {
    w = (await getActive())!;
    const s = w.exercises[0].sets[i] ?? null;
    if (!s) break;
    await updateSet(ex.id, s.id, { weight: sets[i][0], reps: sets[i][1] });
    if (tickAll || i === 0) prs.push(await toggleSetDone(ex.id, s.id));
  }
  const id = await finishWorkout();
  return { id, prs };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("addExercises", () => {
  it("appends the exercises in order and returns the new cards' ids", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Bench" }] });
    const ids = await addExercises([SQUAT, "Deadlift"]);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => e.exercise_id)).toEqual(["Bench", SQUAT, "Deadlift"]);
    expect(ids).toEqual([w.exercises[1].id, w.exercises[2].id]);
    expect(ids).not.toContain(w.exercises[0].id);
  });
});

describe("addPlannedSets", () => {
  it("appends extra sets to an exercise already in the workout, copying its last set's weight and reps", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 2 }] });
    const ex = (await getActive())!.exercises[0];
    await updateSet(ex.id, ex.sets[1].id, { weight: 80, reps: 6 });
    const n = await addPlannedSets([{ key: "2026-10-14|" + SQUAT, exercise_id: SQUAT, sets: 3 }]);
    const w = (await getActive())!;
    expect(n).toBe(3);
    expect(w.exercises).toHaveLength(1);
    expect(w.exercises[0].sets.map((s) => [s.weight, s.reps, s.done])).toEqual([["", "", false], [80, 6, false], [80, 6, false], [80, 6, false], [80, 6, false]]);
    expect(new Set(w.exercises[0].sets.map((s) => s.id)).size).toBe(5);
  });

  it("adds a new exercise with the planned number of sets, pre-filled from last time", async () => {
    await logSets([[60, 10], [60, 9]]);
    await startWorkout({ exercises: [{ exercise_id: "Bench" }] });
    const n = await addPlannedSets([{ key: "d|" + SQUAT, exercise_id: SQUAT, sets: 4 }]);
    const w = (await getActive())!;
    expect(n).toBe(4);
    expect(w.exercises.map((e) => e.exercise_id)).toEqual(["Bench", SQUAT]);
    // History had 2 sets; the plan asks for 4. The last one's weight and reps fill the rest.
    expect(w.exercises[1].sets.map((s) => [s.weight, s.reps])).toEqual([[60, 10], [60, 9], [60, 9], [60, 9]]);
  });

  it("gives a new exercise target reps from last time, else 8-12, and keeps an existing exercise's target", async () => {
    await logSets([[60, 10], [60, 9]]);
    await startWorkout({ exercises: [{ exercise_id: "Bench", target_reps: "5" }] });
    await addPlannedSets([
      { key: "d|" + SQUAT, exercise_id: SQUAT, sets: 2 },
      { key: "d|Deadlift", exercise_id: "Deadlift", sets: 2 },
      { key: "d|Bench", exercise_id: "Bench", sets: 1 },
    ]);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => [e.exercise_id, e.target_reps])).toEqual([["Bench", "5"], [SQUAT, "9-10"], ["Deadlift", "8-12"]]);
  });

  it("never adds the same item twice, and remembers it on the workout", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 3 }] });
    const item = { key: "d|" + SQUAT, exercise_id: SQUAT, sets: 2 };
    expect(await addPlannedSets([item])).toBe(2);
    expect(await addPlannedSets([item, { key: "d|Deadlift", exercise_id: "Deadlift", sets: 3 }])).toBe(3);
    expect(await addPlannedSets([item])).toBe(0);
    const w = (await getActive())!;
    expect(w.exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([[SQUAT, 5], ["Deadlift", 3]]);
    expect(w.added_keys).toEqual(["d|" + SQUAT, "d|Deadlift"]);
  });

  const item = { key: "d|" + SQUAT, exercise_id: SQUAT, sets: 2 };
  const shape = async () => (await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.length]);
  const added = async (key = item.key) => isAdded((await getActive())!, key);

  it("can be added again after the exercise is removed", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Bench", target_sets: 1 }] });
    await addPlannedSets([item]);
    expect(await added()).toBe(true);
    await removeExercise((await getActive())!.exercises[1].id);
    expect(await added()).toBe(false);
    expect(await addPlannedSets([item])).toBe(2);
    expect(await addPlannedSets([item])).toBe(0);
    expect(await shape()).toEqual([["Bench", 1], [SQUAT, 2]]);
    expect((await getActive())!.added_keys).toEqual([item.key]);
  });

  it("stays added while one of its sets is left, and frees up once they are all removed", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 2 }] });
    await addPlannedSets([item]);
    const ex = (await getActive())!.exercises[0];
    // One of the sets that were there before: not what was added.
    await removeSet(ex.id, ex.sets[0].id);
    await removeSet(ex.id, ex.sets[2].id);
    expect(await added()).toBe(true);
    expect(await addPlannedSets([item])).toBe(0);
    await removeSet(ex.id, ex.sets[3].id);
    expect(await added()).toBe(false);
    expect(await addPlannedSets([item])).toBe(2);
    expect(await shape()).toEqual([[SQUAT, 3]]);
  });

  it("frees up when the exercise is swapped for another", async () => {
    await startWorkout();
    await addPlannedSets([item]);
    await swapExercise((await getActive())!.exercises[0].id, "Deadlift");
    expect(await added()).toBe(false);
    expect(await addPlannedSets([item])).toBe(2);
    expect(await shape()).toEqual([["Deadlift", 2], [SQUAT, 2]]);
  });

  it("stays added after a swap that keeps one of its sets as done", async () => {
    await startWorkout();
    await addPlannedSets([item]);
    const ex = (await getActive())!.exercises[0];
    await updateSet(ex.id, ex.sets[0].id, { weight: 50, reps: 5 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    await swapExercise(ex.id, "Deadlift");
    expect(await added()).toBe(true);
    expect(await addPlannedSets([item])).toBe(0);
  });

  it("an old workout with keys but no set ids still counts them, swapped-in ones too", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 2 }] });
    await db.active.update("active", { added_keys: [item.key] });
    expect(await added()).toBe(true);
    expect(await added(item.key + "|Leg_Press")).toBe(true);
    expect(await addPlannedSets([item])).toBe(0);
    expect(await added("d|Deadlift|Leg_Press")).toBe(false);
  });

  it("a swapped-in share is separate from the exercise's own once set ids are kept", async () => {
    await startWorkout();
    await addPlannedSets([item]);
    const extra = { ...item, key: item.key + "|Leg_Press", sets: 3 };
    expect(await added(extra.key)).toBe(false);
    expect(await addPlannedSets([extra])).toBe(3);
    expect(await addPlannedSets([item, extra])).toBe(0);
    expect(await shape()).toEqual([[SQUAT, 5]]);
  });

  it("does not record a key when nothing was added for it", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 1 }] });
    const id = (await getActive())!.exercises[0].id;
    // The exercise goes away while the history of the other one is still being read.
    const adding = addPlannedSets([item, { key: "d|Deadlift", exercise_id: "Deadlift", sets: 3 }]);
    await removeExercise(id);
    expect(await adding).toBe(3);
    expect((await getActive())!.added_keys).toEqual(["d|Deadlift"]);
    expect(await addPlannedSets([item])).toBe(2);
  });

  it("does nothing with no workout in progress", async () => {
    expect(await addPlannedSets([{ key: "d|x", exercise_id: SQUAT, sets: 3 }])).toBe(0);
    expect(await getActive()).toBeUndefined();
  });

  it("saves a finished workout the same way: the remembered keys are not uploaded", async () => {
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 1 }] });
    await addPlannedSets([{ key: "d|" + SQUAT, exercise_id: SQUAT, sets: 1 }]);
    const w = (await getActive())!;
    const ex = w.exercises[0];
    await updateSet(ex.id, ex.sets[1].id, { weight: 50, reps: 5 });
    await toggleSetDone(ex.id, ex.sets[1].id);
    const id = await finishWorkout();
    const row = await db.workouts.get(id!);
    expect(Object.keys(row!)).not.toContain("added_keys");
    expect(JSON.stringify(await db.outbox.toArray())).not.toContain("added_keys");
  });
});

describe("workout flow (offline)", () => {
  it("saves ticked sets locally and queues them for sync", async () => {
    const { id, prs } = await logSets([[60, 10], [60, 10], [60, 9]]);
    expect(prs.flat()).toEqual([]); // first time logging: no PR fanfare
    expect(await db.workouts.get(id!)).toBeTruthy();
    expect(await db.active.get("active")).toBeUndefined();

    const outbox = await db.outbox.orderBy("seq").toArray();
    expect(outbox.map((o) => o.table)).toEqual(["workouts", "workout_exercises", "sets", "sets", "sets"]);

    const last = await lastSession(SQUAT);
    expect(last?.sets.map((s) => [s.weight, s.reps])).toEqual([[60, 10], [60, 10], [60, 9]]);
  });

  it("pre-fills next session from last time and detects PRs once", async () => {
    await logSets([[60, 10], [60, 10]]);

    await startWorkout();
    await addExercises([SQUAT]);
    const w = (await getActive())!;
    const ex = w.exercises[0];
    expect(ex.sets.map((s) => [s.weight, s.reps])).toEqual([[60, 10], [60, 10]]);

    await updateSet(ex.id, ex.sets[0].id, { weight: 62.5 });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual(["weight", "e1rm"]);
    await updateSet(ex.id, ex.sets[1].id, { weight: 62.5 });
    // Same as the set just done → not a new PR, but session volume beats last time.
    expect(await toggleSetDone(ex.id, ex.sets[1].id)).toEqual(["volume"]);
  });

  it("counts logged RIR in e1RM PRs and stores the RIR-aware e1RM", async () => {
    await logSets([[60, 10], [60, 10]]);

    await startWorkout();
    await addExercises([SQUAT]);
    const w = (await getActive())!;
    const ex = w.exercises[0];
    // 60x10 with 2 reps left is 12 effective reps (84 kg), above last time's 80 kg.
    await updateSet(ex.id, ex.sets[0].id, { weight: 60, reps: 10, rir: 2 });
    expect(await toggleSetDone(ex.id, ex.sets[0].id)).toEqual(["e1rm"]);
    // A set ticked before must count with its RIR too: 60x10 with no RIR is not a new best now.
    await updateSet(ex.id, ex.sets[1].id, { weight: 60, reps: 10 });
    expect(await toggleSetDone(ex.id, ex.sets[1].id)).not.toContain("e1rm");
    await finishWorkout();
    const rows = (await db.outbox.toArray()).filter((o) => o.table === "personal_records").map((o) => o.row as { type: string; value: number });
    expect(rows.find((r) => r.type === "e1rm")?.value).toBe(84);
  });

  it("drops unticked sets and saves nothing for an empty workout", async () => {
    const { id } = await logSets([[50, 8], [50, 8], [50, 8]], false);
    const last = await lastSession(SQUAT);
    expect(last?.workout.id).toBe(id);
    expect(last?.sets).toHaveLength(1);

    await startWorkout();
    expect(await finishWorkout()).toBeNull();
  });

  it("deleting an unsynced workout removes its queued uploads", async () => {
    const { id } = await logSets([[60, 10]]);
    await deleteWorkout(id!);
    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ table: "workouts", op: "delete", row: { id } });
    expect(await db.workouts.count()).toBe(0);
    expect(await db.sets.count()).toBe(0);
  });
});

// Home shows "Workout in progress" exactly while this row exists (see HomeStart.test.tsx).
describe("active workout row", () => {
  it("exists as soon as startWorkout resolves, before any navigation", async () => {
    const w = await startWorkout();
    expect(await getActive()).toEqual(w);
  });

  it("starting again replaces the one row rather than adding a second", async () => {
    const first = await startWorkout();
    const second = await startWorkout({ name: "Push day", routineId: "r1" });
    expect(await db.active.count()).toBe(1);
    expect((await getActive())?.id).toBe(second.id);
    expect(second.id).not.toBe(first.id);
  });

  it("is cleared by finishing, with or without sets, and by deleting", async () => {
    await logSets([[60, 10]]);
    expect(await getActive()).toBeUndefined();

    await startWorkout();
    await finishWorkout();
    expect(await getActive()).toBeUndefined();

    await startWorkout({ exercises: [{ exercise_id: SQUAT }] });
    await discardWorkout();
    expect(await getActive()).toBeUndefined();
  });
});

describe("lastRepsTarget", () => {
  it("is the reps of the last session, else 8-12", async () => {
    expect(await lastRepsTarget(SQUAT)).toBe("8-12");
    await logSets([[60, 12], [60, 8]]);
    expect(await lastRepsTarget(SQUAT)).toBe("8-12");
    await logSets([[70, 6], [70, 6]]);
    expect(await lastRepsTarget(SQUAT)).toBe("6");
  });
});

describe("a target set with Use on a summary", () => {
  const prefill = async () => (await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.map((s) => [s.weight, s.reps])]);

  it("starts the lift's next workout from it instead of last time, a routine keeping its set count", async () => {
    await logSets([[60, 10], [60, 10]]);
    await setNextTarget(SQUAT, { sets: 3, reps: 8, weight: 55, reason: "r" }, new Date(Date.now() + 1000));
    await startWorkout();
    await addExercises([SQUAT, "Deadlift"]);
    expect(await prefill()).toEqual([[SQUAT, [[55, 8], [55, 8], [55, 8]]], ["Deadlift", [["", ""], ["", ""], ["", ""]]]]);
    await discardWorkout();
    await startWorkout({ exercises: [{ exercise_id: SQUAT, target_sets: 2, target_reps: "8-12" }] });
    expect(await prefill()).toEqual([[SQUAT, [[55, 8], [55, 8]]]]);
  });

  it("is ignored when a session of the lift ended after it was set, even if it started before (pulled from another device)", async () => {
    await logSets([[60, 10], [60, 10]]);
    await setNextTarget(SQUAT, { sets: 3, reps: 8, weight: 55, reason: "r" }, new Date(Date.now() + 1000));
    await db.workouts.toCollection().modify({ ended_at: new Date(Date.now() + 5000).toISOString() });
    await startWorkout();
    await addExercises([SQUAT]);
    expect(await prefill()).toEqual([[SQUAT, [[60, 10], [60, 10]]]]);
  });

  it("is cleared once a workout with the lift is logged, and kept by one without it", async () => {
    await setNextTarget(SQUAT, { sets: 3, reps: 8, weight: 55, reason: "r" });
    await setNextTarget("Deadlift", { sets: 3, reps: 5, weight: 100, reason: "r" });
    await logSets([[55, 8]]);
    expect(Object.keys(await nextTargetMap())).toEqual(["Deadlift"]);
    // A workout with nothing ticked logs nothing and keeps it.
    await startWorkout();
    await addExercises(["Deadlift"]);
    expect(await finishWorkout()).toBeNull();
    expect(Object.keys(await nextTargetMap())).toEqual(["Deadlift"]);
  });

  it("the clear is queued with the workout, so the other devices stop using the target too", async () => {
    await setNextTarget(SQUAT, { sets: 3, reps: 8, weight: 55, reason: "r" });
    await db.outbox.clear();
    await logSets([[55, 8]]);
    const cleared = (await db.next_targets.get(SQUAT))!;
    expect(cleared.target).toBeNull();
    const queued = (await db.outbox.orderBy("seq").toArray()).map((o) => o.table);
    expect(queued[0]).toBe("workouts");
    expect(queued.filter((t) => t === "next_targets")).toHaveLength(1);
    expect((await db.outbox.filter((o) => o.table === "next_targets").first())!.row).toEqual(cleared);
    // The old meta key is never written again.
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
  });
});
