import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import { createRoutine } from "@/lib/routines";
import { dayKey, getDay } from "@/lib/planner";

// planDay refuses the write (for example the date just became a past day).
vi.mock("@/lib/planner", async (orig) => ({ ...(await orig<typeof import("@/lib/planner")>()), planDay: vi.fn(async () => false) }));

import { addMiniToToday } from "@/components/routines/MiniWorkoutCard";

const NOW = new Date(2026, 9, 14, 12, 0, 0);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("addMiniToToday when planDay refuses", () => {
  it("says it could not plan instead of reporting success, and plans nothing", async () => {
    const mini = await createRoutine({ name: "Mini", exercises: [{ exercise_id: "bench" }] });
    expect(await addMiniToToday(mini, NOW)).toBe("Could not plan today. Try again.");
    expect(await getDay(dayKey(NOW))).toBeUndefined();
  });

  it("does the same when adding onto a planned routine", async () => {
    const base = await createRoutine({ name: "Base", exercises: [{ exercise_id: "squat" }] });
    const mini = await createRoutine({ name: "Mini", exercises: [{ exercise_id: "bench" }] });
    await db.planned_days.put({ id: "d", date: dayKey(NOW), routine_id: base, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: "x" });
    expect(await addMiniToToday(mini, NOW)).toBe("Could not plan today. Try again.");
    expect((await getDay(dayKey(NOW)))!.routine_id).toBe(base);
  });
});
