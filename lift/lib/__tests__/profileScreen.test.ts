import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { loadProfileLocal } from "../profileScreen";
import { DEFAULT_SETTINGS, getSettings, saveSettings } from "../settings";
import { DEFAULT_REMINDERS } from "../reminders";

beforeEach(async () => {
  await db.meta.clear();
  await db.measurements.clear();
  await db.planned_days.clear();
});

const measure = (type: string, value: number, date: string) =>
  db.measurements.put({ id: `${type}-${date}`, type, value, date, created_at: `${date}T08:00:00Z` } as never);

const planned = (id: string, date: string, status = "planned") =>
  db.planned_days.put({ id, date, routine_id: null, status, workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: "t" } as never);

describe("getSettings", () => {
  it("is the defaults with nothing stored, and the stored values over them", async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
    await saveSettings({ unit: "lb", theme: "dark" });
    expect(await getSettings()).toEqual({ ...DEFAULT_SETTINGS, unit: "lb", theme: "dark" });
  });
});

describe("loadProfileLocal", () => {
  it("gives defaults on an empty device", async () => {
    expect(await loadProfileLocal("2026-12-04")).toEqual({
      settings: DEFAULT_SETTINGS,
      reminders: DEFAULT_REMINDERS,
      plannedDates: [],
      avatar: null,
      height: undefined,
      weight: undefined,
      rest: 90,
    });
  });

  it("reads everything the Profile tab shows in one go", async () => {
    await saveSettings({ unit: "lb", weekStart: 0 });
    await db.meta.put({ key: "avatar", value: "data:image/jpeg;base64,AAA" });
    await db.meta.put({ key: "default_rest_sec", value: 120 });
    await measure("height", 180, "2026-11-01");
    await measure("body_weight", 80, "2026-11-01");
    await measure("body_weight", 79.5, "2026-12-01");
    await planned("p1", "2026-12-05");
    await planned("p2", "2026-12-03"); // before today: left out
    await planned("p3", "2026-12-06", "skipped");

    const out = await loadProfileLocal("2026-12-04");
    expect(out.settings).toEqual({ ...DEFAULT_SETTINGS, unit: "lb", weekStart: 0 });
    expect(out.avatar).toBe("data:image/jpeg;base64,AAA");
    expect(out.rest).toBe(120);
    expect(out.height?.value).toBe(180);
    expect(out.weight?.value).toBe(79.5);
    expect(out.plannedDates).toEqual(["2026-12-05"]);
  });
});
