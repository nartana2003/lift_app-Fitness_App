import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../offline/db";
import { getDay, markGymDay, moveDay, planDay, rescheduleDay, setReminderTime, skipDay, swapDays } from "../planner";

beforeEach(async () => {
  // Wednesday 14 Oct 2026: the dates below are today or later (past dates are refused).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 14, 12, 0, 0) });
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => {
  vi.useRealTimers();
});

const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";

describe("setReminderTime", () => {
  it("sets a time on a marked day and queues it for sync", async () => {
    await markGymDay(WED);
    expect(await setReminderTime(WED, "06:00")).toBe(true);
    expect((await getDay(WED))?.reminder_time).toBe("06:00");
    const last = (await db.outbox.toArray()).at(-1)!;
    expect(last).toMatchObject({ table: "planned_days", op: "upsert", row: { date: WED, reminder_time: "06:00" } });
  });

  it("works on a day with a routine and keeps the routine", async () => {
    await planDay(THU, "r1");
    await setReminderTime(THU, "17:00");
    expect(await getDay(THU)).toMatchObject({ routine_id: "r1", status: "planned", reminder_time: "17:00" });
  });

  it("clears with null, kept as an explicit null so the clear reaches the server", async () => {
    await markGymDay(WED);
    await setReminderTime(WED, "06:00");
    expect(await setReminderTime(WED, null)).toBe(true);
    expect((await getDay(WED))!.reminder_time).toBeNull();
    const last = (await db.outbox.toArray()).at(-1)!;
    expect(last.row).toMatchObject({ date: WED, reminder_time: null });
  });

  it("does nothing when the value is unchanged", async () => {
    await markGymDay(WED);
    await setReminderTime(WED, "06:00");
    const before = (await db.outbox.toArray()).length;
    expect(await setReminderTime(WED, "06:00")).toBe(false);
    expect(await setReminderTime(WED, null)).toBe(true);
    expect(await setReminderTime(WED, null)).toBe(false);
    expect((await db.outbox.toArray()).length).toBe(before + 1);
  });

  it("rejects invalid times and never creates a row", async () => {
    await markGymDay(WED);
    for (const bad of ["25:00", "6:00", "06:60", "", "noon"]) expect(await setReminderTime(WED, bad)).toBe(false);
    expect("reminder_time" in (await getDay(WED))!).toBe(false);
    expect(await setReminderTime(FRI, "06:00")).toBe(false);
    expect(await getDay(FRI)).toBeUndefined();
  });

  it("only a planned day can have one", async () => {
    await markGymDay(WED);
    await setReminderTime(WED, "06:00");
    await skipDay(WED, "busy");
    expect(await setReminderTime(WED, "07:00")).toBe(false);
  });
});

describe("a reminder time travels with the workout", () => {
  it("moveDay: the new day takes the moved day's time", async () => {
    await planDay(WED, "r1");
    await setReminderTime(WED, "06:00");
    await moveDay(WED, FRI);
    expect(await getDay(FRI)).toMatchObject({ status: "planned", routine_id: "r1", reminder_time: "06:00" });
  });

  it("moveDay: a day with no time keeps the target's own time", async () => {
    await planDay(WED, "r1");
    await markGymDay(FRI);
    await setReminderTime(FRI, "19:00");
    await moveDay(WED, FRI);
    expect((await getDay(FRI))?.reminder_time).toBe("19:00");
  });

  it("rescheduleDay: the dropped day takes the time and the old row is gone", async () => {
    await planDay(WED, "r1");
    await setReminderTime(WED, "06:00");
    expect(await rescheduleDay(WED, FRI)).toBe(true);
    expect(await getDay(FRI)).toMatchObject({ routine_id: "r1", reminder_time: "06:00" });
    expect(await getDay(WED)).toBeUndefined();
  });

  it("swapDays swaps the times with the routines", async () => {
    await planDay(WED, "r1");
    await planDay(THU, "r2");
    await setReminderTime(WED, "06:00");
    await setReminderTime(THU, "17:00");
    expect(await swapDays(WED, THU)).toBe(true);
    expect(await getDay(WED)).toMatchObject({ routine_id: "r2", reminder_time: "17:00" });
    expect(await getDay(THU)).toMatchObject({ routine_id: "r1", reminder_time: "06:00" });
  });

  it("swapDays: a day without a time clears the other's", async () => {
    await planDay(WED, "r1");
    await planDay(THU, "r2");
    await setReminderTime(WED, "06:00");
    await swapDays(WED, THU);
    expect((await getDay(WED))!.reminder_time).toBeNull(); // had 06:00, now cleared so the server copy is cleared too
    expect((await getDay(THU))?.reminder_time).toBe("06:00");
  });
});
