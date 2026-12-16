import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, type ActiveWorkout } from "../offline/db";
import { createCustomExercise, deleteCustomExercise } from "../customExercises";

beforeEach(async () => { await Promise.all(db.tables.map((t) => t.clear())); });

const re = (id: string, routine_id: string, exercise_id: string, position: number) =>
  ({ id, routine_id, exercise_id, position, target_sets: 3, target_reps: "8-12" });
const act = (ids: string[]): ActiveWorkout => ({
  key: "active", id: "w", started_at: "2026-01-01T00:00:00Z", routine_id: null, name: null,
  exercises: ids.map((e, i) => ({ id: `ae${i}`, exercise_id: e, sets: [] })),
});
const outbox = async () => (await db.outbox.toArray()).filter((o) => o.table !== "exercises" || o.op === "delete");

describe("deleteCustomExercise edge cases", () => {
  it("same exercise twice in one routine: both removed, positions contiguous", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.routine_exercises.bulkPut([re("a", "r", "bench", 0), re("b", "r", c.id, 1), re("c", "r", "squat", 2), re("d", "r", c.id, 3), re("e", "r", "row", 4)]);
    await deleteCustomExercise(c.id);
    const rows = (await db.routine_exercises.toArray()).sort((x, y) => x.position - y.position);
    expect(rows.map((r) => [r.exercise_id, r.position])).toEqual([["bench", 0], ["squat", 1], ["row", 2]]);
    const ops = await db.outbox.toArray();
    expect(ops.filter((o) => o.table === "routine_exercises" && o.op === "delete").map((o) => o.row.id).sort()).toEqual(["b", "d"]);
  });

  it("several routines: only affected ones change; others untouched and not queued", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.routine_exercises.bulkPut([re("a", "r1", c.id, 0), re("b", "r1", "bench", 1), re("c", "r2", "squat", 0), re("d", "r3", "row", 0), re("e", "r3", c.id, 1)]);
    await db.outbox.clear();
    await deleteCustomExercise(c.id);
    expect((await db.routine_exercises.get("b"))!.position).toBe(0);
    expect((await db.routine_exercises.get("c"))!.position).toBe(0);
    expect((await db.routine_exercises.get("d"))!.position).toBe(0);
    const ops = await db.outbox.toArray();
    const touched = ops.filter((o) => o.table === "routine_exercises").map((o) => o.row.id);
    expect(touched).not.toContain("c");
    expect(touched).not.toContain("d"); // d did not move
    expect(ops.filter((o) => o.table === "routine_exercises" && o.op === "upsert").map((o) => o.row.id)).toEqual(["b"]);
  });

  it("only exercise in a routine: routine row stays, routine_exercises empty", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.routines.put({ id: "r", name: "Solo" } as never);
    await db.routine_exercises.put(re("a", "r", c.id, 0));
    await deleteCustomExercise(c.id);
    expect(await db.routine_exercises.count()).toBe(0);
    expect(await db.routines.get("r")).toBeTruthy();
  });

  it("active workout with only that exercise: left with empty exercises, still present", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.active.put(act([c.id]));
    await deleteCustomExercise(c.id);
    const a = await db.active.get("active");
    expect(a).toBeTruthy();
    expect(a!.exercises).toEqual([]);
  });

  it("active workout keeps other exercises in order", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.active.put(act(["bench", c.id, "squat"]));
    await deleteCustomExercise(c.id);
    expect((await db.active.get("active"))!.exercises.map((e) => e.exercise_id)).toEqual(["bench", "squat"]);
  });

  it("no active workout: does not create one", async () => {
    const c = await createCustomExercise({ name: "X" });
    await deleteCustomExercise(c.id);
    expect(await db.active.get("active")).toBeUndefined();
  });

  it("finished workout logs keep the id", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.workout_exercises.put({ id: "we", workout_id: "w", exercise_id: c.id, position: 0 } as never);
    await deleteCustomExercise(c.id);
    expect((await db.workout_exercises.get("we"))!.exercise_id).toBe(c.id);
  });

  it("non-custom id: must not strip a catalogue exercise from routines or the active workout", async () => {
    await db.routine_exercises.bulkPut([re("a", "r", "bench", 0), re("b", "r", "squat", 1)]);
    await db.active.put(act(["bench"]));
    await deleteCustomExercise("bench");
    expect(await db.routine_exercises.count()).toBe(2);
    expect((await db.active.get("active"))!.exercises).toHaveLength(1);
  });

  it("repeat delete is harmless", async () => {
    const c = await createCustomExercise({ name: "X" });
    await db.routine_exercises.bulkPut([re("a", "r", c.id, 0), re("b", "r", "bench", 1)]);
    await deleteCustomExercise(c.id);
    const before = await db.outbox.count();
    await deleteCustomExercise(c.id);
    expect((await db.routine_exercises.toArray()).map((r) => r.id)).toEqual(["b"]);
    expect(await db.custom_exercises.get(c.id)).toBeUndefined();
    expect(before).toBeGreaterThan(0);
  });

  it("queues exercise delete exactly once per call and rows are in the outbox", async () => {
    const c = await createCustomExercise({ name: "X" });
    await deleteCustomExercise(c.id);
    expect((await outbox()).filter((o) => o.table === "exercises" && o.op === "delete")).toHaveLength(1);
  });
});
