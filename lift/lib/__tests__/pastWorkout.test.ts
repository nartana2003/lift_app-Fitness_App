import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { workoutDetail } from "../history";
import { addPastExercises, addPastSet, removePastSets } from "../pastWorkout";

const START = "2026-12-20T18:00:00.000Z";
const END = "2026-12-20T19:00:00.000Z";
const detail = async () => workoutDetail((await db.workouts.get("w1"))!);
const queue = async () => (await db.outbox.orderBy("seq").toArray()).map((i) => [i.table, i.op, i.row.id]);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.workouts.put({ id: "w1", started_at: START, ended_at: END, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we1", workout_id: "w1", exercise_id: "bench", position: 0 });
  await db.sets.bulkPut([
    { id: "s1", workout_exercise_id: "we1", set_no: 1, reps: 10, weight: 60, is_warmup: false, rir: 1, completed_at: END },
    { id: "s2", workout_exercise_id: "we1", set_no: 2, reps: 8, weight: 62.5, is_warmup: false, rir: 1, completed_at: END },
  ]);
});

describe("addPastSet", () => {
  it("adds a set after the last one with its numbers, dated to the workout, and queues it", async () => {
    const id = await addPastSet("we1");
    const d = await detail();
    expect(d.exercises[0].sets.at(-1)).toEqual({ id, workout_exercise_id: "we1", set_no: 3, reps: 8, weight: 62.5, is_warmup: false, rir: null, completed_at: END });
    expect(d.volume).toBe(600 + 500 + 500);
    expect(await queue()).toEqual([["sets", "upsert", id]]);
  });

  it("copies a cardio set's time and distance, and never adds a warm-up", async () => {
    await db.sets.clear();
    await db.sets.put({ id: "c1", workout_exercise_id: "we1", set_no: 4, reps: 0, weight: 0, is_warmup: true, rir: null, completed_at: END, duration_sec: 600, distance_km: 2 });
    const id = await addPastSet("we1");
    expect(await db.sets.get(id!)).toMatchObject({ set_no: 5, duration_sec: 600, distance_km: 2, is_warmup: false });
  });

  it("adds a blank set to an exercise with none, dated to the start when the workout has no end", async () => {
    await db.sets.clear();
    await db.workouts.update("w1", { ended_at: null });
    const id = await addPastSet("we1");
    expect(await db.sets.get(id!)).toMatchObject({ set_no: 1, reps: 0, weight: 0, completed_at: START });
  });

  it("does nothing when the exercise is gone", async () => {
    expect(await addPastSet("nope")).toBeNull();
    expect(await queue()).toEqual([]);
  });
});

describe("addPastExercises", () => {
  it("appends each exercise with one blank set, queued before its sets", async () => {
    const ids = await addPastExercises("w1", ["curl", "row"]);
    const d = await detail();
    expect(d.exercises.map((e) => [e.exercise_id, e.position, e.sets.length])).toEqual([["bench", 0, 2], ["curl", 1, 1], ["row", 2, 1]]);
    expect(d.exercises.slice(1).map((e) => e.sets[0].id)).toEqual(ids);
    expect(await queue()).toEqual([
      ["workout_exercises", "upsert", d.exercises[1].id],
      ["workout_exercises", "upsert", d.exercises[2].id],
      ["sets", "upsert", ids[0]],
      ["sets", "upsert", ids[1]],
    ]);
  });

  it("does nothing when the workout is gone", async () => {
    expect(await addPastExercises("nope", ["curl"])).toEqual([]);
    expect(await db.workout_exercises.count()).toBe(1);
  });
});

describe("removePastSets", () => {
  it("removes a set and keeps its exercise while others are left", async () => {
    const id = (await addPastSet("we1"))!;
    await removePastSets([id]);
    expect((await detail()).exercises[0].sets.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect((await queue()).at(-1)).toEqual(["sets", "delete", id]);
  });

  it("with blankOnly keeps filled sets and removes a blank one with its exercise", async () => {
    const [blank, reps, time] = await addPastExercises("w1", ["curl", "row", "run"]);
    await db.sets.update(reps, { reps: 12 });
    await db.sets.update(time, { duration_sec: 300 });
    const blankWe = (await db.sets.get(blank))!.workout_exercise_id;
    await removePastSets([blank, reps, time], true);
    expect((await detail()).exercises.map((e) => e.exercise_id)).toEqual(["bench", "row", "run"]);
    expect((await queue()).slice(-2)).toEqual([["sets", "delete", blank], ["workout_exercises", "delete", blankWe]]);
  });

  it("removes a set saved earlier", async () => {
    await removePastSets(["s1"]);
    expect((await detail()).exercises[0].sets.map((s) => s.id)).toEqual(["s2"]);
    expect(await queue()).toEqual([["sets", "delete", "s1"]]);
  });

  it("never removes the workout's last set, also with two quick taps", async () => {
    await Promise.all([removePastSets(["s1"]), removePastSets(["s2"])]);
    expect((await detail()).exercises[0].sets).toHaveLength(1);
    expect(await queue()).toHaveLength(1);
    await removePastSets([(await db.sets.toArray())[0].id]);
    expect(await db.sets.count()).toBe(1);
    expect(await db.workout_exercises.count()).toBe(1);
  });

  it("the blank clean-up keeps one set when nothing else is left", async () => {
    const blanks = await addPastExercises("w1", ["curl", "row"]);
    await removePastSets(["s1", "s2"]);
    await removePastSets(blanks, true);
    expect((await detail()).exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([["curl", 1]]);
  });

  it("does not count another workout's sets", async () => {
    await db.workouts.put({ id: "w2", started_at: START, ended_at: END, notes: null, routine_id: null });
    await db.workout_exercises.put({ id: "we9", workout_id: "w2", exercise_id: "bench", position: 0 });
    await db.sets.put({ ...(await db.sets.get("s1"))!, id: "s9", workout_exercise_id: "we9" });
    await removePastSets(["s9"]);
    expect(await db.sets.get("s9")).toBeTruthy();
  });

  it("ignores ids that are already gone", async () => {
    await removePastSets(["nope"]);
    await removePastSets([]);
    expect(await queue()).toEqual([]);
  });
});
