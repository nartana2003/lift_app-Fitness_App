import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterAll, describe, expect, it } from "vitest";
import { db, LEGACY_NEXT_TARGETS_KEY } from "../db";

// db version 9 moves the next workout targets out of meta into their own synced
// table and queues them for upload. A target set before the update must not be lost.

const T = { sets: 3, reps: 8, weight: 55, reason: "r" };

/** The store as an app before version 9 left it (same schema as versions 1-8 of db.ts). */
async function seedVersion8(meta: { key: string; value: unknown }[], outbox: Record<string, unknown>[] = []) {
  db.close();
  await Dexie.delete("lift");
  const old = new Dexie("lift");
  old.version(8).stores({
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
  });
  await old.open();
  await old.table("meta").bulkPut(meta);
  if (outbox.length) await old.table("outbox").bulkAdd(outbox);
  await old.table("workouts").put({ id: "w1", started_at: "2026-11-01T10:00:00.000Z", ended_at: null, notes: null, routine_id: null });
  old.close();
  await db.open();
}

afterAll(() => db.close());

describe("upgrade to db version 9", () => {
  it("copies every target into the new table with its Use time as the change time, queues each and removes the meta key", async () => {
    await seedVersion8([
      { key: LEGACY_NEXT_TARGETS_KEY, value: { squat: { ...T, set_at: "2026-12-20T09:00:00.000Z" }, bench: { ...T, held: true, set_at: "2026-12-21T09:00:00Z" } } },
      { key: "settings", value: { unit: "kg" } },
    ]);
    const rows = await db.next_targets.orderBy("exercise_id").toArray();
    expect(rows).toEqual([
      { exercise_id: "bench", target: { ...T, held: true, set_at: "2026-12-21T09:00:00Z" }, updated_at: "2026-12-21T09:00:00.000Z" },
      { exercise_id: "squat", target: { ...T, set_at: "2026-12-20T09:00:00.000Z" }, updated_at: "2026-12-20T09:00:00.000Z" },
    ]);
    const out = await db.outbox.toArray();
    expect(out.map((o) => [o.table, o.op, o.row.exercise_id])).toEqual([
      ["next_targets", "upsert", "squat"],
      ["next_targets", "upsert", "bench"],
    ]);
    expect(out[0].row).toEqual(rows[1]);
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
    // Nothing else is touched.
    expect((await db.meta.get("settings"))?.value).toEqual({ unit: "kg" });
    expect(await db.workouts.get("w1")).toBeTruthy();
    expect(db.verno).toBe(10);
  });

  it("queues the targets after what was already waiting, which is kept", async () => {
    await seedVersion8([{ key: LEGACY_NEXT_TARGETS_KEY, value: { squat: { ...T, set_at: "2026-12-20T09:00:00.000Z" } } }], [
      { table: "workouts", op: "upsert", row: { id: "w1" }, created_at: "2026-11-01T00:00:00.000Z" },
    ]);
    expect((await db.outbox.orderBy("seq").toArray()).map((o) => o.table)).toEqual(["workouts", "next_targets"]);
  });

  it("drops malformed entries and queues nothing when there is nothing to keep", async () => {
    await seedVersion8([{ key: LEGACY_NEXT_TARGETS_KEY, value: { a: null, b: { ...T, sets: 0, set_at: "2026-12-20T09:00:00Z" }, c: { ...T, set_at: "garbage" }, d: "x" } }]);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
  });

  it("a stored value that is not a map upgrades cleanly", async () => {
    await seedVersion8([{ key: LEGACY_NEXT_TARGETS_KEY, value: ["x"] }]);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.meta.get(LEGACY_NEXT_TARGETS_KEY)).toBeUndefined();
  });

  it("a store with no targets upgrades cleanly, and a new install gets the table", async () => {
    await seedVersion8([{ key: "settings", value: {} }]);
    expect(await db.next_targets.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    db.close();
    await Dexie.delete("lift");
    await db.open();
    expect(db.tables.map((t) => t.name)).toContain("next_targets");
  });
});
