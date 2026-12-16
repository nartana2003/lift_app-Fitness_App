import { describe, expect, it } from "vitest";
import { highLoadMuscle, weeklyLoad } from "../trainingLoad";
import type { WorkoutLite } from "../progress";
import { suggest, type LoggedSession } from "../overload";

// Wednesday 2026-12-16 noon; with weekStart 1 this week began Monday 2026-12-14.
const NOW = new Date(2026, 11, 16, 12);
const DAY = 864e5;
const MONDAY = new Date(2026, 11, 14);

const muscles: Record<string, { muscle_groups: string[]; secondary_groups?: string[] }> = {
  bench: { muscle_groups: ["Chest"], secondary_groups: ["Triceps"] },
  fly: { muscle_groups: ["Chest"] },
  row: { muscle_groups: ["Back"] },
};
const get = (id: string) => muscles[id];

/** A workout `weeksAgo` weeks before this week's Monday plus `dayOffset` days, with `n` sets of one exercise. */
function w(weeksAgo: number, n: number, id = "fly", over: Partial<WorkoutLite> = {}, dayOffset = 1): WorkoutLite {
  const at = new Date(MONDAY.getTime() - weeksAgo * 7 * DAY + dayOffset * DAY).toISOString();
  return {
    id: `${weeksAgo}-${id}-${n}-${dayOffset}`,
    started_at: at,
    ended_at: at,
    notes: null,
    volume: 0,
    setCount: n,
    exercises: [{ exercise_id: id, sets: Array.from({ length: n }, () => ({ reps: 10, weight: 50 })) }],
    ...over,
  };
}
/** Four trained weeks of `n` chest sets each, then a week this week of `now` sets (this week starts Monday). */
const usual = (n: number) => [1, 2, 3, 4].map((k) => w(k, n));
const thisWeek = (n: number) => w(0, n, "fly", {}, 0);
const chest = (ws: WorkoutLite[]) => weeklyLoad(ws, get, 1, NOW).Chest;

describe("weeklyLoad", () => {
  it("compares this week with the average of the previous 4 trained weeks", () => {
    expect(chest([...usual(4), thisWeek(6)])).toEqual({ thisWeek: 6, baseline: 4 });
  });

  it("leaves out a week with no workout, so a holiday does not lower the baseline", () => {
    const ws = [w(1, 6), w(3, 6), w(4, 6), thisWeek(9)];
    expect(chest(ws)).toEqual({ thisWeek: 9, baseline: 6 });
  });

  it("is empty with fewer than 2 trained weeks", () => {
    expect(chest([w(1, 8), thisWeek(20)])).toBeUndefined();
    expect(weeklyLoad([], get, 1, NOW)).toEqual({});
  });

  it("a trained week without the muscle counts as 0 sets for it", () => {
    const ws = [w(1, 8), w(2, 8), w(3, 2, "row"), w(4, 2, "row")];
    expect(chest(ws)).toEqual({ thisWeek: 0, baseline: 4 });
  });

  it("credits secondary muscles at half a set", () => {
    const ws = [1, 2, 3, 4].map((k) => w(k, 8, "bench")).concat(w(0, 4, "bench", {}, 0));
    const load = weeklyLoad(ws, get, 1, NOW);
    expect(load.Triceps).toEqual({ thisWeek: 2, baseline: 4 });
    expect(load.Chest).toEqual({ thisWeek: 4, baseline: 8 });
  });

  it("ignores a workout still in progress and warm-up sets", () => {
    const open = thisWeek(10);
    open.ended_at = null;
    const warm = w(0, 3, "fly", {}, 0);
    warm.exercises[0].sets.forEach((s) => ((s as { is_warmup?: boolean }).is_warmup = true));
    expect(chest([...usual(4), open, warm])).toEqual({ thisWeek: 0, baseline: 4 });
  });

  it("a Sunday week start moves the boundary", () => {
    // Sunday before Monday: with weekStart 0 it falls in this week, with 1 it is last week.
    const sat = w(0, 5, "fly", {}, -1);
    expect(weeklyLoad([...usual(4), sat], get, 0, NOW).Chest.thisWeek).toBe(5);
    expect(weeklyLoad([...usual(4), sat], get, 1, NOW).Chest.thisWeek).toBe(0);
  });
});

describe("highLoadMuscle", () => {
  const load = (thisWeek: number, baseline: number) => ({ Chest: { thisWeek, baseline } });

  it("holds at exactly 1.5x, not below", () => {
    expect(highLoadMuscle(load(6, 4), ["Chest"])).toBe("Chest");
    expect(highLoadMuscle(load(5.5, 4), ["Chest"])).toBeNull();
    expect(highLoadMuscle(load(12, 4), ["Chest"])).toBe("Chest");
  });

  it("needs a baseline of at least 4 sets", () => {
    expect(highLoadMuscle(load(9, 3.5), ["Chest"])).toBeNull();
    expect(highLoadMuscle(load(6, 4), ["Chest"])).toBe("Chest");
  });

  it("picks the busiest of the exercise's muscles, and none for unknown input", () => {
    const l = { Chest: { thisWeek: 6, baseline: 4 }, Back: { thisWeek: 12, baseline: 4 } };
    expect(highLoadMuscle(l, ["Chest", "Back"])).toBe("Back");
    expect(highLoadMuscle(l, ["Quads"])).toBeNull();
    expect(highLoadMuscle(undefined, ["Chest"])).toBeNull();
    expect(highLoadMuscle(l, undefined)).toBeNull();
  });
});

describe("the hold in suggest()", () => {
  const range = { min: 8, max: 12 };
  const at = (daysAgo: number, reps: number, weight: number): LoggedSession => ({
    date: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
    sets: Array.from({ length: 3 }, () => ({ reps, weight })),
  });
  const run = (s: LoggedSession[], hl: string | null, eq = "Barbell") => suggest(s, range, eq, ["Chest"], NOW, hl);

  it("turns a weight increase into a hold at last top weight", () => {
    expect(run([at(3, 12, 60)], null)).toMatchObject({ weight: 62.5, reps: 8 });
    expect(run([at(3, 12, 60)], "Chest")).toEqual({
      sets: 3,
      reps: 12,
      weight: 60,
      reason: "High chest volume this week. Hold at 60.",
      held: true,
    });
  });

  it("holds an increase that comes from reps to spare, with the same-weight reps", () => {
    const s: LoggedSession = { date: at(3, 10, 80).date, sets: Array.from({ length: 3 }, () => ({ reps: 10, weight: 80, rir: 2 })) };
    expect(run([s], null)).toMatchObject({ weight: 82.5 });
    expect(run([s], "Chest")).toMatchObject({ weight: 80, reps: 11, reason: "High chest volume this week. Hold at 80." });
  });

  it("leaves same-weight progression, drops, time off and bodyweight reps unchanged", () => {
    expect(run([at(3, 10, 60)], "Chest")).toEqual(run([at(3, 10, 60)], null));
    const missed = [at(9, 6, 60), at(6, 6, 60), at(3, 6, 60)];
    expect(run(missed, "Chest")).toEqual(run(missed, null));
    expect(run(missed, "Chest")!.weight).toBeLessThan(60);
    expect(run([at(20, 12, 60)], "Chest")).toEqual(run([at(20, 12, 60)], null));
    expect(run([at(3, 15, 0)], "Chest", "Bodyweight")).toEqual(run([at(3, 15, 0)], null, "Bodyweight"));
  });
});
