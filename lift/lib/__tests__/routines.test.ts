import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, type ActiveWorkout } from "../offline/db";
import {
  createRoutine,
  deleteRoutine,
  getRoutine,
  listRoutines,
  repRangeFrom,
  routineExercisesFromActive,
  duplicateRoutine,
  updateRoutine,
} from "../routines";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const set = (reps: number | "", weight: number | "", is_warmup = false) => ({
  id: Math.random().toString(36).slice(2),
  reps,
  weight,
  is_warmup,
  rir: null,
  done: true,
});

describe("routines auto-favorite their exercises", () => {
  const favs = async () => (await db.meta.get("favorites"))?.value as string[] | undefined;

  it("favorites exercises on create and on update", async () => {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }, { exercise_id: "fly" }] });
    expect([...(await favs())!].sort()).toEqual(["bench", "fly"]);
    await updateRoutine(id, { exercises: [{ exercise_id: "bench" }, { exercise_id: "dip" }] });
    expect([...(await favs())!].sort()).toEqual(["bench", "dip", "fly"]);
  });

  it("leaves favorites alone when the routine is created with favorite: false", async () => {
    await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench" }] });
    expect(await favs()).toBeUndefined();
    await createRoutine({ name: "Push", favorite: true, exercises: [{ exercise_id: "fly" }] });
    expect(await favs()).toEqual(["fly"]);
  });

  it("does not touch favorites when only renaming", async () => {
    const id = await createRoutine({ name: "Push", exercises: [] });
    await updateRoutine(id, { name: "Pull" });
    expect(await favs()).toBeUndefined();
  });
});

describe("repRangeFrom", () => {
  it("summarises reps as a range, a single number, or the default", () => {
    expect(repRangeFrom([10, 8, 9])).toBe("8-10");
    expect(repRangeFrom([10, 10])).toBe("10");
    expect(repRangeFrom([])).toBe("8-12");
    expect(repRangeFrom([0, 0])).toBe("8-12");
  });
});

describe("routineExercisesFromActive", () => {
  it("ignores warm-ups, counts working sets and merges a repeated exercise", () => {
    const w = {
      exercises: [
        { id: "1", exercise_id: "bench", sets: [set(15, 20, true), set(10, 60), set(8, 60)] },
        { id: "2", exercise_id: "squat", sets: [set(5, 100)] },
        { id: "3", exercise_id: "bench", sets: [set(6, 70)] },
      ],
    } as unknown as ActiveWorkout;
    expect(routineExercisesFromActive(w)).toEqual([
      { exercise_id: "bench", target_sets: 2, target_reps: "8-10" },
      { exercise_id: "squat", target_sets: 1, target_reps: "5" },
    ]);
  });

  it("falls back to the default rep range when nothing was logged", () => {
    const w = { exercises: [{ id: "1", exercise_id: "bench", sets: [set("", "")] }] } as unknown as ActiveWorkout;
    expect(routineExercisesFromActive(w)).toEqual([{ exercise_id: "bench", target_sets: 1, target_reps: "8-12" }]);
  });
});

describe("duplicateRoutine", () => {
  it("copies the name, notes, exercises, sets and reps into a new routine", async () => {
    const id = await createRoutine({
      name: "Push",
      notes: "Heavy week",
      exercises: [
        { exercise_id: "bench", target_sets: 4, target_reps: "6-8" },
        { exercise_id: "fly" },
      ],
    });
    const copyId = await duplicateRoutine(id);
    expect(copyId).toBeDefined();
    expect(copyId).not.toBe(id);

    const copy = await getRoutine(copyId!);
    expect(copy).toMatchObject({ name: "Push (copy)", notes: "Heavy week", kind: "routine", source: "manual" });
    expect(copy!.exercises.map((e) => [e.exercise_id, e.position, e.target_sets, e.target_reps])).toEqual([
      ["bench", 0, 4, "6-8"],
      ["fly", 1, 3, "8-12"],
    ]);
    expect(copy!.exercises.every((e) => e.routine_id === copyId)).toBe(true);
    expect((await getRoutine(id))!.name).toBe("Push");
  });

  it("does not star the exercises again and copies no split-day link", async () => {
    const id = await createRoutine({ name: "Legs", split_day_id: "legs", exercises: [{ exercise_id: "squat" }] });
    await db.meta.clear();
    await duplicateRoutine(id);
    expect(await db.meta.get("favorites")).toBeUndefined();
    const copy = (await listRoutines()).find((r) => r.name === "Legs (copy)");
    expect(copy?.split_day_id ?? null).toBeNull();
  });

  it("returns undefined and writes nothing when the routine does not exist", async () => {
    expect(await duplicateRoutine("missing")).toBeUndefined();
    expect(await db.routines.count()).toBe(0);
  });
});

describe("saving routines", () => {
  it("stores the routine with ordered exercises and queues it for sync", async () => {
    const id = await createRoutine({
      name: "  Push day  ",
      exercises: [
        { exercise_id: "bench", target_sets: 4, target_reps: "6-8" },
        { exercise_id: "fly" },
      ],
    });

    const r = await getRoutine(id);
    expect(r).toMatchObject({ name: "Push day", kind: "routine", source: "manual" });
    expect(r!.exercises.map((e) => [e.exercise_id, e.position, e.target_sets, e.target_reps])).toEqual([
      ["bench", 0, 4, "6-8"],
      ["fly", 1, 3, "8-12"],
    ]);

    const outbox = await db.outbox.orderBy("seq").toArray();
    expect(outbox.map((o) => o.table)).toEqual(["routines", "routine_exercises", "routine_exercises"]);
  });

  it("renames and replaces the exercise list", async () => {
    const id = await createRoutine({ name: "Day A", exercises: [{ exercise_id: "bench" }, { exercise_id: "fly" }] });
    await db.outbox.clear();

    await updateRoutine(id, { name: "Day B", exercises: [{ exercise_id: "squat", target_sets: 5, target_reps: "5" }] });

    const r = await getRoutine(id);
    expect(r!.name).toBe("Day B");
    expect(r!.exercises.map((e) => e.exercise_id)).toEqual(["squat"]);
    expect(await db.routine_exercises.count()).toBe(1);

    const ops = (await db.outbox.orderBy("seq").toArray()).map((o) => `${o.table}:${o.op}`);
    expect(ops).toEqual(["routines:upsert", "routine_exercises:delete", "routine_exercises:delete", "routine_exercises:upsert"]);
  });

  it("deletes a routine and its exercises", async () => {
    const id = await createRoutine({ name: "Gone", exercises: [{ exercise_id: "bench" }] });
    await deleteRoutine(id);
    expect(await getRoutine(id)).toBeUndefined();
    expect(await db.routine_exercises.count()).toBe(0);
    expect((await db.outbox.orderBy("seq").last())).toMatchObject({ table: "routines", op: "delete", row: { id } });
  });

  it("lists routines newest first", async () => {
    const a = await createRoutine({ name: "A", exercises: [{ exercise_id: "x" }] });
    await new Promise((r) => setTimeout(r, 5));
    const b = await createRoutine({ name: "B", exercises: [{ exercise_id: "y" }] });
    expect((await listRoutines()).map((r) => r.id)).toEqual([b, a]);
  });
});
