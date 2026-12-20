import { describe, expect, it } from "vitest";
import { muscleHistory, weekRange } from "../muscleHistory";
import type { WorkoutLite } from "../progress";

const NOW = new Date(2026, 11, 19, 12); // Sat 19 Dec 2026; the week starts Mon 14 Dec
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 18).toISOString();
const w = (iso: string, sets: number, exercise = "row"): WorkoutLite => ({
  id: iso + exercise,
  started_at: iso,
  ended_at: null,
  notes: null,
  volume: 0,
  setCount: sets,
  exercises: [{ exercise_id: exercise, sets: Array.from({ length: sets }, () => ({ reps: 10, weight: 50 })) }],
});
const muscleOf = (id: string) => (id === "row" ? { muscle_groups: ["Back"], secondary_groups: ["Biceps"] } : ["Chest"]);

describe("weekRange", () => {
  it("shows one month once when the week stays in it", () => {
    expect(weekRange(new Date(2026, 11, 14), new Date(2026, 11, 20))).toBe("14-20 Dec");
  });
  it("shows both months when the week spans two, also across a year", () => {
    expect(weekRange(new Date(2026, 11, 28), new Date(2027, 0, 3))).toBe("28 Dec - 3 Jan");
    expect(weekRange(new Date(2026, 9, 26), new Date(2026, 10, 1))).toBe("26 Oct - 1 Nov");
  });
});

describe("muscleHistory", () => {
  it("lists weeks oldest first, each with its start and end date, ending on this week", () => {
    const h = muscleHistory([], "Back", 10, 3, 1, muscleOf, 0, NOW);
    expect(h.weeks.map((x) => x.range)).toEqual(["30 Nov - 6 Dec", "7-13 Dec", "14-20 Dec"]);
    expect(h.weeks.map((x) => x.current)).toEqual([false, false, true]);
  });

  it("follows a Sunday week start", () => {
    const h = muscleHistory([], "Back", 10, 2, 0, muscleOf, 0, NOW);
    expect(h.weeks.map((x) => x.range)).toEqual(["6-12 Dec", "13-19 Dec"]);
  });

  it("credits primary sets fully and secondary ones by half, per week", () => {
    const ws = [w(at(2026, 12, 8), 6), w(at(2026, 12, 16), 4)];
    const back = muscleHistory(ws, "Back", 5, 2, 1, muscleOf, 0, NOW);
    expect(back.weeks.map((x) => x.sets)).toEqual([6, 4]);
    const biceps = muscleHistory(ws, "Biceps", 5, 2, 1, muscleOf, 0, NOW);
    expect(biceps.weeks.map((x) => x.sets)).toEqual([3, 2]);
  });

  it("counts hit weeks and the average over completed weeks only", () => {
    const ws = [w(at(2026, 11, 3), 12), w(at(2026, 12, 1), 9), w(at(2026, 12, 8), 11), w(at(2026, 12, 15), 2)];
    const h = muscleHistory(ws, "Back", 11, 4, 1, muscleOf, 5, NOW);
    expect(h.weeks.map((x) => x.sets)).toEqual([0, 9, 11, 2]);
    expect(h.hit).toBe(1);
    expect(h.past).toBe(3);
    expect(h.avg).toBeCloseTo(20 / 3);
    expect(h.thisWeek).toBe(2);
    expect(h.thisWeekPlanned).toBe(5);
    expect(h.weeks.map((x) => x.met)).toEqual([false, false, true, false]);
  });

  it("plans sets on the current week only, and never below zero", () => {
    const h = muscleHistory([], "Back", 10, 2, 1, muscleOf, 4, NOW);
    expect(h.weeks.map((x) => x.planned)).toEqual([0, 4]);
    expect(muscleHistory([], "Back", 10, 1, 1, muscleOf, -3, NOW).thisWeekPlanned).toBe(0);
  });

  it("ignores warm-ups and workouts outside the range", () => {
    const warm: WorkoutLite = { ...w(at(2026, 12, 15), 0), exercises: [{ exercise_id: "row", sets: [{ reps: 5, weight: 20, is_warmup: true }] }] };
    const h = muscleHistory([warm, w(at(2026, 6, 1), 9)], "Back", 5, 2, 1, muscleOf, 0, NOW);
    expect(h.weeks.map((x) => x.sets)).toEqual([0, 0]);
  });

  it("has a zero average with no completed week", () => {
    const h = muscleHistory([], "Back", 5, 1, 1, muscleOf, 0, NOW);
    expect(h).toMatchObject({ past: 0, hit: 0, avg: 0 });
  });
});
