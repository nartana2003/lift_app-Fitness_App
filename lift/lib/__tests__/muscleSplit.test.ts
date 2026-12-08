import { describe, expect, it } from "vitest";
import { muscleTotals } from "../muscleSplit";
import type { SetLike } from "../prs";

const sets = (n: number, weight: number, reps = 10, is_warmup = false): SetLike[] =>
  Array.from({ length: n }, () => ({ reps, weight, is_warmup }));

const bench = { muscle_groups: ["Chest", "Triceps"], secondary_groups: ["Shoulders"] };
const curl = { muscle_groups: ["Biceps"], secondary_groups: ["Forearms"] };

describe("muscle totals", () => {
  it("is empty for no exercises", () => {
    expect(muscleTotals([])).toEqual([]);
  });

  it("credits primary muscles in full and secondary muscles at half, for sets and volume", () => {
    const r = muscleTotals([{ name: "Bench Press", muscles: bench, sets: sets(3, 60) }]);
    expect(r).toEqual([
      { muscle: "Chest", primary: true, sets: 3, volume: 1800, exercises: ["Bench Press"] },
      { muscle: "Triceps", primary: true, sets: 3, volume: 1800, exercises: ["Bench Press"] },
      { muscle: "Shoulders", primary: false, sets: 1.5, volume: 900, exercises: ["Bench Press"] },
    ]);
  });

  it("leaves out warm-ups, and exercises with only warm-ups", () => {
    const r = muscleTotals([
      { name: "Bench Press", muscles: bench, sets: [...sets(2, 20, 10, true), ...sets(1, 60)] },
      { name: "Curl", muscles: curl, sets: sets(2, 10, 10, true) },
    ]);
    expect(r.map((m) => m.muscle)).toEqual(["Chest", "Triceps", "Shoulders"]);
    expect(r[0]).toMatchObject({ sets: 1, volume: 600 });
  });

  it("sorts by volume, then sets, then name; bodyweight work has 0 volume", () => {
    const r = muscleTotals([
      { name: "Crunch", muscles: ["Abs/Core"], sets: sets(4, 0, 15) },
      { name: "Curl", muscles: curl, sets: sets(3, 12) },
      { name: "Plank", muscles: ["Glutes"], sets: sets(4, 0, 1) },
    ]);
    expect(r.map((m) => [m.muscle, m.sets, m.volume])).toEqual([
      ["Biceps", 3, 360],
      ["Forearms", 1.5, 180],
      ["Abs/Core", 4, 0],
      ["Glutes", 4, 0],
    ]);
  });

  it("adds up a muscle across exercises and lists each exercise once, in order", () => {
    const r = muscleTotals([
      { name: "Bench Press", muscles: bench, sets: sets(2, 50) },
      { name: "Overhead Press", muscles: { muscle_groups: ["Shoulders"], secondary_groups: ["Triceps"] }, sets: sets(2, 30) },
      { name: "Bench Press", muscles: bench, sets: sets(1, 50) },
    ]);
    const shoulders = r.find((m) => m.muscle === "Shoulders")!;
    // Primary on the press, so it counts as primary: 2 full sets plus 3 half sets.
    expect(shoulders).toEqual({ muscle: "Shoulders", primary: true, sets: 3.5, volume: 600 + 750, exercises: ["Bench Press", "Overhead Press"] });
    const triceps = r.find((m) => m.muscle === "Triceps")!;
    expect(triceps).toMatchObject({ primary: true, sets: 4, exercises: ["Bench Press", "Overhead Press"] });
  });

  it("skips exercises with unknown muscles, and a plain list is primary only", () => {
    const r = muscleTotals([
      { name: "Mystery", muscles: undefined, sets: sets(3, 40) },
      { name: "Row", muscles: ["Back", "Lats"], sets: sets(1, 50) },
    ]);
    expect(r.map((m) => [m.muscle, m.primary])).toEqual([
      ["Back", true],
      ["Lats", true],
    ]);
  });

  it("does not count a muscle listed as both primary and secondary twice", () => {
    const r = muscleTotals([{ name: "Dip", muscles: { muscle_groups: ["Triceps"], secondary_groups: ["Triceps", "Chest"] }, sets: sets(2, 0, 8) }]);
    expect(r.map((m) => [m.muscle, m.primary, m.sets])).toEqual([
      ["Triceps", true, 2],
      ["Chest", false, 1],
    ]);
  });
});
