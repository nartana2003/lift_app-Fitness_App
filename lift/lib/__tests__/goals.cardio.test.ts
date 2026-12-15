import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { DEFAULT_GOALS, normalizeGoals, saveGoals, setCardioMinutes, setTarget, type Goals } from "../goals";
import { exportBackup, importBackup, parseBackup, serializeBackup } from "../dataExport";

const stored = async () => (await db.meta.get("goals"))?.value as Goals | undefined;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("cardio minutes goal in Goals", () => {
  it("defaults to 150, also for goals saved before it existed", () => {
    expect(DEFAULT_GOALS.cardioMinutes).toBe(150);
    expect(normalizeGoals(undefined).cardioMinutes).toBe(150);
    expect(normalizeGoals({ sessionsPerWeek: 4 }).cardioMinutes).toBe(150);
  });

  it("keeps a valid stored value and replaces a broken one", () => {
    expect(normalizeGoals({ cardioMinutes: 210 }).cardioMinutes).toBe(210);
    expect(normalizeGoals({ cardioMinutes: -1 }).cardioMinutes).toBe(150);
    expect(normalizeGoals({ cardioMinutes: "300" as unknown as number }).cardioMinutes).toBe(150);
  });

  it("setCardioMinutes stores the goal and leaves the other goals as they were", async () => {
    await saveGoals({ sessionsPerWeek: 5 });
    await setTarget("Chest", 14);
    await setCardioMinutes(200);
    const s = await stored();
    expect(s?.cardioMinutes).toBe(200);
    expect(s?.sessionsPerWeek).toBe(5);
    expect(s?.targets).toEqual({ Chest: 14 });
  });

  it("setCardioMinutes keeps the default for a value out of range", async () => {
    await setCardioMinutes(0);
    expect((await stored())?.cardioMinutes).toBe(150);
  });

  it("muscle target edits keep the cardio goal (regression)", async () => {
    await setCardioMinutes(90);
    await setTarget("Back", 12);
    await saveGoals({ experience: "advanced" });
    expect((await stored())?.cardioMinutes).toBe(90);
  });

  it("goes out in a backup and comes back on import", async () => {
    await setCardioMinutes(240);
    const text = serializeBackup(await exportBackup(new Date("2026-10-16T12:00:00.000Z")));
    await Promise.all(db.tables.map((t) => t.clear()));
    const r = parseBackup(text);
    if (!r.ok) throw new Error(r.error);
    await importBackup(r.backup);
    expect((await stored())?.cardioMinutes).toBe(240);
  });
});
