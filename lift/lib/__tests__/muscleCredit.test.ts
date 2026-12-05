import { describe, expect, it } from "vitest";
import { creditSets, fmtSets, SECONDARY_SET_CREDIT } from "../muscleCredit";
import { intensityLevel } from "../bodyMap";
import { goalProgress } from "../stats";
import { behindDue } from "../push/nudges";
import { periodStats, type WorkoutLite } from "../progress";

const bench = { muscle_groups: ["Chest"], secondary_groups: ["Triceps", "Shoulders"] };

describe("creditSets", () => {
  it("credits a primary-only list a full set per muscle", () => {
    expect(creditSets({}, ["Chest", "Triceps"])).toEqual({ Chest: 1, Triceps: 1 });
    expect(creditSets({}, ["Chest"], 3)).toEqual({ Chest: 3 });
  });

  it("credits secondary muscles half a set", () => {
    expect(SECONDARY_SET_CREDIT).toBe(0.5);
    expect(creditSets({}, bench)).toEqual({ Chest: 1, Triceps: 0.5, Shoulders: 0.5 });
    expect(creditSets({}, bench, 4)).toEqual({ Chest: 4, Triceps: 2, Shoulders: 2 });
  });

  it("an exercise with no secondary muscles counts like before", () => {
    expect(creditSets({}, { muscle_groups: ["Quads"], secondary_groups: [] }, 3)).toEqual({ Quads: 3 });
    expect(creditSets({}, { muscle_groups: ["Quads"] }, 3)).toEqual({ Quads: 3 });
  });

  it("adds onto existing counts and returns the same object", () => {
    const into = { Chest: 2, Triceps: 1 };
    expect(creditSets(into, bench)).toBe(into);
    expect(into).toEqual({ Chest: 3, Triceps: 1.5, Shoulders: 0.5 });
  });

  it("a muscle listed as both primary and secondary gets only the full set; repeated secondaries count once", () => {
    expect(creditSets({}, { muscle_groups: ["Back"], secondary_groups: ["Back", "Biceps", "Biceps"] })).toEqual({ Back: 1, Biceps: 0.5 });
  });

  it("an unknown exercise adds nothing", () => {
    expect(creditSets({ Chest: 1 }, undefined, 5)).toEqual({ Chest: 1 });
    expect(creditSets({}, [], 5)).toEqual({});
  });
});

describe("fmtSets", () => {
  it("shows at most one decimal and drops a trailing .0", () => {
    expect(fmtSets(4)).toBe("4");
    expect(fmtSets(3.5)).toBe("3.5");
    expect(fmtSets(0.5)).toBe("0.5");
    expect(fmtSets(0)).toBe("0");
    expect(fmtSets(12)).toBe("12");
    expect(fmtSets(0.1 + 0.2)).toBe("0.3");
    expect(fmtSets(2.25)).toBe("2.3");
  });
});

describe("fractional sets elsewhere", () => {
  it("body map shade levels hold at the boundaries with half sets", () => {
    expect([0.5, 3.5, 4, 7.5, 8, 11.5, 12].map(intensityLevel)).toEqual([1, 1, 2, 2, 3, 3, 4]);
  });

  it("goal status is met only when done reaches the target", () => {
    const rows = goalProgress({ Chest: 9.5, Triceps: 10, Shoulders: 0.5 }, { Chest: 10, Triceps: 10, Shoulders: 4, Back: 6 });
    const by = Object.fromEntries(rows.map((r) => [r.muscle, r]));
    expect(by.Chest).toMatchObject({ done: 9.5, remaining: 0.5, status: "partial" });
    expect(by.Triceps).toMatchObject({ done: 10, remaining: 0, status: "met" });
    expect(by.Shoulders).toMatchObject({ done: 0.5, remaining: 3.5, status: "partial" });
    expect(by.Back).toMatchObject({ done: 0, remaining: 6, status: "none" });
    expect(rows.filter((r) => r.status === "met")).toHaveLength(1);
  });
});

describe("periodStats credits secondary muscles", () => {
  const wk = (exercise: string, sets: number): WorkoutLite => ({
    id: "w1",
    started_at: new Date(2026, 9, 14, 18).toISOString(),
    ended_at: new Date(2026, 9, 14, 19).toISOString(),
    volume: 1000,
    exercises: [{ exercise_id: exercise, sets: Array.from({ length: sets }, () => ({ reps: 8, weight: 50, is_warmup: false })) }],
  } as WorkoutLite);
  const range = [new Date(2026, 9, 12), new Date(2026, 9, 19)] as const;
  const catalogue: Record<string, { muscle_groups: string[]; secondary_groups: string[] }> = {
    bench: bench,
    situp: { muscle_groups: ["Abs/Core"], secondary_groups: [] },
  };

  it("3 bench sets give 3 chest and 1.5 for each secondary muscle", () => {
    const s = periodStats([wk("bench", 3)], ...range, (id) => catalogue[id]);
    expect(s.sets_by_muscle).toEqual({ Chest: 3, Triceps: 1.5, Shoulders: 1.5 });
  });

  it("totals do not change for exercises with no secondary muscles", () => {
    const s = periodStats([wk("situp", 4)], ...range, (id) => catalogue[id]);
    expect(s.sets_by_muscle).toEqual({ "Abs/Core": 4 });
  });

  it("a plain primary-only list still counts a full set per muscle", () => {
    const s = periodStats([wk("bench", 2)], ...range, () => ["Chest", "Triceps"]);
    expect(s.sets_by_muscle).toEqual({ Chest: 2, Triceps: 2 });
  });
});

describe("behind nudge uses the same credit", () => {
  const behind = { days: [3, 4], time: "18:00", dayTimes: { 3: "06:00", 4: "17:00" }, behindNudge: true };
  const now = new Date("2026-10-15T17:05:00Z");
  const set = (exercise_id: string) => ({ exercise_id, started_at: "2026-10-13T10:00:00Z", is_warmup: false });
  const muscleOf = (id: string) => (id === "bench" ? bench : undefined);

  it("counts half a set for secondary muscles when working out what is left", () => {
    // 4 bench sets: Chest 4, Triceps 2, Shoulders 2. Targets 6 each: 2 + 4 + 4 = 10 sets left over 3 muscles.
    const weekSets = Array.from({ length: 4 }, () => set("bench"));
    const due = behindDue(behind, { weekSets, targets: { Chest: 6, Triceps: 6, Shoulders: 6 } }, muscleOf, now, "UTC");
    expect(due).toMatchObject({ kind: "behind", setsLeft: 10, muscles: 3 });
  });

  it("is not behind when primary plus half credit reaches the targets", () => {
    const weekSets = Array.from({ length: 4 }, () => set("bench"));
    expect(behindDue(behind, { weekSets, targets: { Chest: 4, Triceps: 2, Shoulders: 2 } }, muscleOf, now, "UTC")).toBeNull();
  });
});
