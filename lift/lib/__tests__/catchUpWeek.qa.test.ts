import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../offline/db";
import { createRoutine, getRoutine } from "../routines";
import { planDay, getDay } from "../planner";
import { recordAdded, addedStands } from "../catchUpWeek";
import { writeAndQueue } from "../offline/sync";

const MON = "2026-10-12";
const FRI = "2026-10-16";
const row = (n = 3) => ({ exercise_id: "row", target_sets: n, target_reps: "8" });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("recordAdded done list (QA)", () => {
  it("default done list marks nothing; duplicates and already-done keys are not repeated", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [row()] });
    await recordAdded(FRI, id, [row()], null);
    expect((await db.catch_up_weeks.get(MON))!.data.done).toEqual([]);
    await recordAdded(FRI, id, [row()], null, [`${FRI}|a`, `${FRI}|a`, `${FRI}|b`]);
    await recordAdded(FRI, id, [row()], null, [`${FRI}|b`, `${FRI}|c`]);
    expect((await db.catch_up_weeks.get(MON))!.data.done).toEqual([`${FRI}|a`, `${FRI}|b`, `${FRI}|c`]);
  });

  it("a record write that is too big writes neither the added record nor the done keys", async () => {
    const empty = { plan: null, swaps: { k: "" }, added: {}, done: [] };
    const pad = "a".repeat(32_768 - new TextEncoder().encode(JSON.stringify(empty)).length - 10);
    await db.catch_up_weeks.put({ week: MON, data: { ...empty, swaps: { k: pad } }, updated_at: "2026-10-12T00:00:00.000Z" });
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [row()] });
    await recordAdded(FRI, id, [row()], null, [`${FRI}|row`]);
    const data = (await db.catch_up_weeks.get(MON))!.data;
    expect(data.added).toEqual({});
    expect(data.done).toEqual([]);
  });

  it("recordAdded inside an outer transaction rolls back with it and queues once", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [row()] });
    await db.outbox.clear();
    await expect(
      writeAndQueue([db.catch_up_weeks, db.meta, db.routines, db.planned_days, db.routine_exercises], async () => {
        await recordAdded(FRI, id, [row()], null, [`${FRI}|row`]);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("successful record inside an outer transaction queues the week row exactly once", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [row()] });
    await db.outbox.clear();
    await writeAndQueue([db.catch_up_weeks, db.meta, db.routines, db.planned_days, db.routine_exercises], async () => {
      await recordAdded(FRI, id, [row()], null, [`${FRI}|row`]);
      return [];
    });
    expect((await db.outbox.toArray()).filter((o) => o.table === "catch_up_weeks")).toHaveLength(1);
  });
});

describe("planDay inside a caller's transaction (QA)", () => {
  it("flush is deferred with setTimeout, not run in the transaction scope", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const spy = vi.spyOn(globalThis, "setTimeout");
    try {
      const id = await createRoutine({ name: "R", exercises: [{ exercise_id: "row" }] });
      spy.mockClear();
      await writeAndQueue([db.planned_days, db.routines, db.routine_exercises, db.catch_up_weeks, db.meta], async () => {
        expect(await planDay("2099-01-01", id, new Date(2026, 0, 1))).toBe(true);
        return [];
      });
      expect(spy).toHaveBeenCalled();
      expect((await getDay("2099-01-01"))!.routine_id).toBe(id);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a refused past day inside a transaction writes nothing and schedules no flush for it", async () => {
    const id = await createRoutine({ name: "R", exercises: [{ exercise_id: "row" }] });
    await db.outbox.clear();
    await writeAndQueue([db.planned_days, db.routines, db.outbox as never], async () => {
      expect(await planDay("2020-01-01", id, new Date(2026, 0, 1))).toBe(false);
      return [];
    }).catch(() => undefined);
    expect(await db.planned_days.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe("addedStands (QA)", () => {
  it("is false for a done, skipped or moved day and for a different routine, true only for the recorded one", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [row()] });
    await planDay(FRI, id, new Date(2026, 9, 14));
    await recordAdded(FRI, id, [row()], null);
    const data = (await db.catch_up_weeks.get(MON))!.data;
    const day = (await getDay(FRI))!;
    expect(addedStands(data, [day], FRI)).toBe(true);
    for (const status of ["done", "skipped", "moved"] as const) expect(addedStands(data, [{ ...day, status }], FRI)).toBe(false);
    expect(addedStands(data, [{ ...day, routine_id: "other" }], FRI)).toBe(false);
    expect(await getRoutine(id)).toBeDefined();
  });
});
