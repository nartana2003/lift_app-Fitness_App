import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "../db";

// db version 10 adds the food log's tables. Nothing an older app stored may change.

afterAll(() => db.close());

describe("upgrade to db version 10", () => {
  it("adds empty food tables and keeps every row and queued change from version 9", async () => {
    db.close();
    await Dexie.delete("lift");
    const old = new Dexie("lift");
    old.version(9).stores({
      workouts: "id, started_at",
      workout_exercises: "id, workout_id, exercise_id",
      sets: "id, workout_exercise_id",
      outbox: "++seq",
      active: "key",
      meta: "key",
      measurements: "id, type, date, [type+date]",
      photos: "id, taken_at",
      custom_exercises: "id, name",
      routines: "id, created_at",
      routine_exercises: "id, routine_id",
      planned_days: "id, &date",
      exercise_renames: "exercise_id",
      exercise_media: "exercise_id",
      catch_up_weeks: "week",
      next_targets: "exercise_id",
    });
    await old.open();
    const at = "2026-12-20T09:00:00.000Z";
    const seed: Record<string, Record<string, unknown>> = {
      workouts: { id: "w1", started_at: at, ended_at: null, notes: null, routine_id: null },
      measurements: { id: "m1", type: "calories", value: 2100, date: "2026-12-20" },
      meta: { key: "settings", value: { unit: "kg" } },
      next_targets: { exercise_id: "squat", target: null, updated_at: at },
      outbox: { seq: 1, table: "workouts", op: "upsert", row: { id: "w1" }, created_at: at },
    };
    for (const [table, row] of Object.entries(seed)) await old.table(table).put(row);
    old.close();

    await db.open();
    expect(db.verno).toBe(10);
    for (const [table, row] of Object.entries(seed)) expect(await db.table(table).toArray()).toEqual([row]);
    expect([await db.meals.count(), await db.foods.count(), await db.food_settings.count()]).toEqual([0, 0, 0]);
  });

  it("a new install gets the tables", async () => {
    db.close();
    await Dexie.delete("lift");
    await db.open();
    expect(db.tables.map((t) => t.name)).toEqual(expect.arrayContaining(["meals", "foods", "food_settings"]));
  });
});
