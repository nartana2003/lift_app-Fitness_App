// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import { getDay } from "@/lib/planner";
import { savePlan } from "@/lib/catchUpWeek";
import type { MuscleGroup } from "@/lib/muscles";

vi.mock("@/lib/catalogue", () => ({ useCatalogue: () => ({ loading: false, exercises: [], get: () => undefined }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { addToDay, AddFailed } from "@/components/goals/WeeklyGoalsCard";

const NOW = new Date(2026, 9, 14, 12, 0, 0);
const MON = "2026-10-12";
const TUE = "2026-10-13";
const FRI = "2026-10-16";
const add = (date: string, id: string, sets: number, muscle: MuscleGroup = "Chest") => ({ exercise_id: id, muscle, date, sets, reason: "" });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => vi.useRealTimers());

describe("addToDay after a reconciled save", () => {
  it("a double add after reconcile adds once", async () => {
    await savePlan(MON, { trainingDays: [FRI], additions: [{ ...add(FRI, "bench", 3), in_routine: false, also: [] }] }, false, true);
    await Promise.all([addToDay(FRI, [add(FRI, "bench", 3)], NOW), addToDay(FRI, [add(FRI, "bench", 3)], NOW)]);
    const routines = await db.routines.toArray();
    const rex = await db.routine_exercises.toArray();
    expect(routines).toHaveLength(1);
    expect(rex.map((e) => e.target_sets)).toEqual([3]);
    const d = (await db.catch_up_weeks.get(MON))!.data;
    expect(d.done).toEqual([`${FRI}|bench`]);
    expect(d.plan!.additions).toHaveLength(1);
  });

  it("a past day: rejects with AddFailed 'That day has passed.' and leaves no half state", async () => {
    const err = await addToDay(TUE, [add(TUE, "bench", 3)], NOW).catch((e) => e);
    expect(err).toBeInstanceOf(AddFailed);
    expect((err as AddFailed).text).toBe("That day has passed.");
    expect(await db.routines.count()).toBe(0);
    expect(await db.routine_exercises.count()).toBe(0);
    expect(await db.planned_days.count()).toBe(0);
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await getDay(TUE)).toBeUndefined();
  });

  it("a failed past-day add does not block a later valid add on another day", async () => {
    await addToDay(TUE, [add(TUE, "bench", 3)], NOW).catch(() => undefined);
    await expect(addToDay(FRI, [add(FRI, "bench", 3)], NOW)).resolves.toMatch(/Planned/);
    expect(await db.routines.count()).toBe(1);
  });

  it("a failed add on a date does not block a retry on the same date", async () => {
    await addToDay(TUE, [add(TUE, "bench", 3)], NOW).catch(() => undefined);
    await expect(addToDay(TUE, [add(TUE, "bench", 3)], NOW)).rejects.toBeInstanceOf(AddFailed);
  });
});
