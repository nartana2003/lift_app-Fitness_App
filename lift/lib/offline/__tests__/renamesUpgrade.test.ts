import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterAll, describe, expect, it } from "vitest";
import { db, LEGACY_RENAMES_KEY } from "../db";

// db version 6 moves renames out of meta into their own table and queues them
// for upload. The user's existing renames must never be lost.

/** The store as an app before version 6 left it (same schema as versions 1-5 of db.ts). */
async function seedVersion5(meta: { key: string; value: unknown }[], outbox: Record<string, unknown>[] = []) {
  db.close();
  await Dexie.delete("lift");
  const old = new Dexie("lift");
  old.version(5).stores({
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
  });
  await old.open();
  await old.table("meta").bulkPut(meta);
  if (outbox.length) await old.table("outbox").bulkAdd(outbox);
  await old.table("workouts").put({ id: "w1", started_at: "2026-11-01T10:00:00.000Z", ended_at: null, notes: null, routine_id: null });
  old.close();
  await db.open();
}

afterAll(() => db.close());

describe("upgrade to db version 6", () => {
  it("copies every rename into the new table, stamped as the oldest change, queues each for upload and removes the meta key", async () => {
    await seedVersion5([
      { key: LEGACY_RENAMES_KEY, value: { squat: "Back Squat", "custom-abc": "My Fly" } },
      { key: "settings", value: { unit: "kg" } },
    ]);
    const rows = await db.exercise_renames.orderBy("exercise_id").toArray();
    expect(rows.map((r) => [r.exercise_id, r.name])).toEqual([
      ["custom-abc", "My Fly"],
      ["squat", "Back Squat"],
    ]);
    // Any real change made since, on any device, wins over a copied rename.
    for (const r of rows) expect(r.updated_at).toBe("1970-01-01T00:00:00.000Z");
    const out = await db.outbox.toArray();
    expect(out.map((o) => [o.table, o.op, o.row.exercise_id, o.row.name])).toEqual([
      ["exercise_renames", "upsert", "squat", "Back Squat"],
      ["exercise_renames", "upsert", "custom-abc", "My Fly"],
    ]);
    expect(out[0].row.updated_at).toBe(rows.find((r) => r.exercise_id === "squat")!.updated_at);
    expect(await db.meta.get(LEGACY_RENAMES_KEY)).toBeUndefined();
    // Nothing else is touched.
    expect((await db.meta.get("settings"))?.value).toEqual({ unit: "kg" });
    expect(await db.workouts.get("w1")).toBeTruthy();
  });

  it("queues the renames after what was already waiting, which is kept", async () => {
    await seedVersion5([{ key: LEGACY_RENAMES_KEY, value: { squat: "Back Squat" } }], [
      { table: "workouts", op: "upsert", row: { id: "w1" }, created_at: "2026-11-01T00:00:00.000Z" },
    ]);
    expect((await db.outbox.orderBy("seq").toArray()).map((o) => o.table)).toEqual(["workouts", "exercise_renames"]);
  });

  it("drops junk entries and queues nothing when there is nothing to keep", async () => {
    await seedVersion5([{ key: LEGACY_RENAMES_KEY, value: { a: "", b: 5, c: "  " } }]);
    expect(await db.exercise_renames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.meta.get(LEGACY_RENAMES_KEY)).toBeUndefined();
  });

  it("a store with no renames upgrades cleanly", async () => {
    await seedVersion5([{ key: "settings", value: {} }]);
    expect(await db.exercise_renames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    // Opens at the latest version (8 added catch_up_weeks), having run the version 6 upgrade.
    expect(db.verno).toBe(8);
  });

  it("a new install gets the table without an upgrade step", async () => {
    db.close();
    await Dexie.delete("lift");
    await db.open();
    expect(db.tables.map((t) => t.name)).toContain("exercise_renames");
    expect(await db.outbox.count()).toBe(0);
  });
});
