import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type PlannedDayRow } from "../offline/db";
import { createRoutine } from "../routines";
import { clearDay, dayKey, getDay, isPastDay, markDone, markGymDay, moveDay, moveOptions, planDay, skipDay, undoSkip, weekDays } from "../planner";

beforeEach(async () => {
  // Monday 12 Oct 2026, so the dates below are today or later (past dates are refused).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 12, 12, 0, 0) });
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("past days", () => {
  it("isPastDay is true only before today", () => {
    const now = new Date(2026, 9, 14, 12);
    expect(isPastDay("2026-10-13", now)).toBe(true);
    expect(isPastDay("2026-10-14", now)).toBe(false);
    expect(isPastDay("2026-10-15", now)).toBe(false);
  });

  it("planDay and markGymDay refuse a past date and write nothing", async () => {
    expect(await planDay("2026-10-11", "r1")).toBe(false);
    expect(await markGymDay("2026-10-11")).toBe(false);
    expect(await db.planned_days.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("planDay and markGymDay still write today and later", async () => {
    expect(await planDay(MON, "r1")).toBe(true);
    expect(await markGymDay(THU)).toBe(true);
    expect(await db.planned_days.count()).toBe(2);
  });

  it("a past row that already exists keeps its status (done, skipped, moved)", async () => {
    await db.planned_days.bulkPut([
      { id: "a", date: "2026-10-08", routine_id: "r1", status: "done", workout_id: "w", skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: "x" },
      { id: "b", date: "2026-10-09", routine_id: "r1", status: "skipped", workout_id: null, skip_reason: "busy", skip_note: null, moved_to: null, moved_from: null, created_at: "x" },
    ]);
    expect(await planDay("2026-10-08", "r2")).toBe(false);
    expect(await getDay("2026-10-08")).toMatchObject({ status: "done", routine_id: "r1" });
    expect(await getDay("2026-10-09")).toMatchObject({ status: "skipped", routine_id: "r1" });
  });
});

const MON = "2026-10-12";
const THU = "2026-10-15";

describe("weekDays", () => {
  it("returns 7 days starting on the chosen first day", () => {
    const wed = new Date(2026, 9, 14);
    expect(weekDays(1, wed).map(dayKey)[0]).toBe("2026-10-12"); // Monday
    expect(weekDays(0, wed).map(dayKey)[0]).toBe("2026-10-11"); // Sunday
    expect(weekDays(1, wed)).toHaveLength(7);
  });
});

describe("planning a day", () => {
  it("plans, then clears", async () => {
    await planDay(MON, "r1");
    expect(await getDay(MON)).toMatchObject({ routine_id: "r1", status: "planned" });
    const outbox = await db.outbox.toArray();
    expect(outbox[0]).toMatchObject({ table: "planned_days", op: "upsert" });

    await clearDay(MON);
    expect(await getDay(MON)).toBeUndefined();
    expect((await db.outbox.toArray()).at(-1)).toMatchObject({ op: "delete" });
  });

  it("keeps one row per day when re-planned", async () => {
    await planDay(MON, "r1");
    await planDay(MON, "r2");
    expect(await db.planned_days.count()).toBe(1);
    expect((await getDay(MON))!.routine_id).toBe("r2");
  });
});

describe("skipping and moving", () => {
  it("records the reason and note", async () => {
    await planDay(MON, "r1");
    await skipDay(MON, "sick", "  flu  ");
    expect(await getDay(MON)).toMatchObject({ status: "skipped", skip_reason: "sick", skip_note: "flu" });
  });

  it("moves the routine to another day and marks the original", async () => {
    await planDay(MON, "r1");
    await moveDay(MON, THU, "busy");

    expect(await getDay(MON)).toMatchObject({ status: "moved", skip_reason: "busy", moved_to: THU, routine_id: "r1" });
    expect(await getDay(THU)).toMatchObject({ status: "planned", routine_id: "r1", moved_from: MON });
  });

  it("moves with no reason or note", async () => {
    await planDay(MON, "r1");
    await moveDay(MON, THU);

    expect(await getDay(MON)).toMatchObject({ status: "moved", skip_reason: null, skip_note: null, moved_to: THU, routine_id: "r1" });
    expect(await getDay(THU)).toMatchObject({ status: "planned", routine_id: "r1", moved_from: MON });
    await undoSkip(MON);
    expect(await getDay(MON)).toMatchObject({ status: "planned", moved_to: null });
    expect(await getDay(THU)).toBeUndefined();
  });

  it("queues both days in order, in the outbox", async () => {
    await planDay(MON, "r1");
    await db.outbox.clear();
    await moveDay(MON, THU, "busy", " meeting ");
    const outbox = await db.outbox.orderBy("seq").toArray();
    expect(outbox).toHaveLength(2);
    expect(outbox[0]).toMatchObject({ table: "planned_days", op: "upsert", row: { date: MON, status: "moved", skip_note: "meeting" } });
    expect(outbox[1]).toMatchObject({ table: "planned_days", op: "upsert", row: { date: THU, status: "planned", moved_from: MON } });
  });

  it("undoing a move removes the new day again", async () => {
    await planDay(MON, "r1");
    await moveDay(MON, THU, "busy");
    await undoSkip(MON);

    expect(await getDay(MON)).toMatchObject({ status: "planned", skip_reason: null, moved_to: null });
    expect(await getDay(THU)).toBeUndefined();
  });

  it("undoing a move keeps the new day if it's already done", async () => {
    await planDay(MON, "r1");
    await moveDay(MON, THU, "busy");
    await markDone(THU, "w1");
    await undoSkip(MON);

    expect(await getDay(THU)).toMatchObject({ status: "done", workout_id: "w1" });
  });

  it("undoing a plain skip just re-plans the day", async () => {
    await planDay(MON, "r1");
    await skipDay(MON, "tired");
    await undoSkip(MON);
    expect(await getDay(MON)).toMatchObject({ status: "planned", skip_reason: null, routine_id: "r1" });
  });
});

describe("moveDay is atomic", () => {
  // Make the write to the target day fail, after the original day was written.
  const failTarget = (date: string) => {
    if (date === THU) throw new Error("disk full");
  };
  const onCreating = (_k: unknown, obj: PlannedDayRow) => failTarget(obj.date);
  const onUpdating = (_m: unknown, _k: unknown, obj: PlannedDayRow) => failTarget(obj.date);

  afterEach(() => {
    db.planned_days.hook("creating").unsubscribe(onCreating);
    db.planned_days.hook("updating").unsubscribe(onUpdating);
  });

  it("leaves neither day changed when the second write fails (new target day)", async () => {
    await planDay(MON, "r1");
    const before = await getDay(MON);
    const outboxBefore = await db.outbox.count();
    db.planned_days.hook("creating", onCreating);

    await expect(moveDay(MON, THU, "busy")).rejects.toThrow();

    expect(await getDay(MON)).toEqual(before);
    expect(await getDay(THU)).toBeUndefined();
    expect(await db.outbox.count()).toBe(outboxBefore);
  });

  it("leaves neither day changed when the second write fails (existing target day)", async () => {
    await planDay(MON, "r1");
    await skipDay(THU, "rest");
    const monBefore = await getDay(MON);
    const thuBefore = await getDay(THU);
    const outboxBefore = await db.outbox.count();
    db.planned_days.hook("updating", onUpdating);

    await expect(moveDay(MON, THU, "busy")).rejects.toThrow();

    expect(await getDay(MON)).toEqual(monBefore);
    expect(await getDay(THU)).toEqual(thuBefore);
    expect(await db.outbox.count()).toBe(outboxBefore);
  });
});

describe("moveOptions", () => {
  const days = weekDays(1, new Date(2026, 9, 14)); // Mon 12 – Sun 18 Oct
  const now = new Date(2026, 9, 14, 12); // Wed

  const plan = (rows: Partial<PlannedDayRow>[]) =>
    new Map(rows.map((r) => [r.date!, { ...r, id: "x", status: r.status ?? "planned" } as PlannedDayRow]));

  it("offers only free days from today onwards", () => {
    const opts = moveOptions(days, plan([{ date: MON, routine_id: "r1" }, { date: "2026-10-16", routine_id: "r2" }]), MON, now);
    expect(opts.map(dayKey)).toEqual(["2026-10-14", "2026-10-15", "2026-10-17", "2026-10-18"]);
  });

  it("excludes days already trained", () => {
    const opts = moveOptions(days, plan([{ date: "2026-10-15", status: "done" }]), MON, now);
    expect(opts.map(dayKey)).not.toContain("2026-10-15");
  });
});

describe("clearing a day with a catch-up copy", () => {
  it("deletes the catch-up routine made for that day", async () => {
    const id = await createRoutine({ name: "Push + catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench" }] });
    await planDay(MON, id);
    await clearDay(MON);
    expect(await db.routines.get(id)).toBeUndefined();
  });

  it("keeps it while another day still uses it", async () => {
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench" }] });
    await planDay(MON, id);
    await planDay(THU, id);
    await clearDay(MON);
    expect(await db.routines.get(id)).toBeDefined();
  });

  it("never deletes the user's own routine, even with a catch-up-like name", async () => {
    const own = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }] });
    await planDay(MON, own);
    await clearDay(MON);
    expect(await db.routines.get(own)).toBeDefined();
  });
});
