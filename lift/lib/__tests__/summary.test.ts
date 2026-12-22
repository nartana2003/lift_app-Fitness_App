import { describe, expect, it } from "vitest";
import { roleMapData } from "../bodyMap";
import { dayKey, type WorkoutLite } from "../progress";
import {
  defaultPeriod,
  monthMuscles,
  musclesTrained,
  parsePeriod,
  pastPeriods,
  periodChange,
  periodLabel,
  periodWins,
  setsDone,
  shiftPeriod,
  stalledLifts,
  weekMuscles,
} from "../summary";

type S = { reps: number; weight: number; is_warmup?: boolean; duration_sec?: number; distance_km?: number };
const sets = (n: number, reps: number, weight: number): S[] => Array.from({ length: n }, () => ({ reps, weight }));

/** A finished one hour workout on a local day in Dec 2026 unless a full date is given. */
function w(day: number | Date, ex: Record<string, S[]>): WorkoutLite {
  const at = typeof day === "number" ? new Date(2026, 11, day, 10) : day;
  const exercises = Object.entries(ex).map(([exercise_id, s]) => ({ exercise_id, sets: s }));
  const work = exercises.flatMap((e) => e.sets).filter((s) => !s.is_warmup);
  return {
    id: `${at.getTime()}`,
    started_at: at.toISOString(),
    ended_at: new Date(at.getTime() + 3600e3).toISOString(),
    notes: null,
    volume: work.reduce((a, s) => a + s.reps * s.weight, 0),
    setCount: work.length,
    exercises,
  };
}
const dec = (d: number, h = 0) => new Date(2026, 11, d, h);
const muscleOf = (id: string) =>
  ({ bench: { muscle_groups: ["Chest"], secondary_groups: ["Triceps"] }, row: { muscle_groups: ["Back"], secondary_groups: ["Biceps"] }, dips: { muscle_groups: ["Triceps"] } })[id];
const targets = { Chest: 6, Back: 6, Triceps: 4, Neck: 8 };
const bench = (n: number, reps = 8, weight = 60) => ({ bench: sets(n, reps, weight) });

describe("periods", () => {
  it("follows the week start setting", () => {
    expect(dayKey(parsePeriod("week", "2026-12-20", 1, dec(22))!)).toBe("2026-12-14");
    expect(dayKey(parsePeriod("week", "2026-12-20", 0, dec(22))!)).toBe("2026-12-20");
    expect(dayKey(parsePeriod("month", "2026-11-30", 1, dec(22))!)).toBe("2026-11-01");
  });

  it("refuses dates that are not real or in the future", () => {
    for (const d of [null, "", "x", "2026-13-01", "2026-02-30", "2026-12-28"]) expect(parsePeriod("week", d, 1, dec(22))).toBeNull();
  });

  it("opens the last finished period, or the current one when that is empty or on its last day", () => {
    const both = [w(16, bench(1)), w(21, bench(1))];
    expect(dayKey(defaultPeriod("week", both, 1, dec(22)))).toBe("2026-12-14");
    expect(dayKey(defaultPeriod("week", [both[1]], 1, dec(22)))).toBe("2026-12-21");
    expect(dayKey(defaultPeriod("week", both, 1, dec(27, 20)))).toBe("2026-12-21");
    expect(dayKey(defaultPeriod("week", [both[0]], 1, dec(27, 20)))).toBe("2026-12-14");
    expect(dayKey(defaultPeriod("month", both, 1, dec(22)))).toBe("2026-12-01");
  });

  it("labels and lists periods", () => {
    expect(periodLabel("week", dec(14))).toBe("14-20 Dec 2026");
    expect(periodLabel("week", dec(28))).toBe("28 Dec - 3 Jan 2027");
    expect(periodLabel("month", dec(1))).toBe("December 2026");
    const list = [w(15, bench(1)), w(16, bench(1)), w(1, bench(1))];
    expect(pastPeriods("week", list, 1).map(dayKey)).toEqual(["2026-12-14", "2026-11-30"]);
    expect(pastPeriods("month", list, 1).map(dayKey)).toEqual(["2026-12-01"]);
    expect(dayKey(shiftPeriod("month", dec(1), 1))).toBe("2027-01-01");
  });
});

describe("periodChange", () => {
  const list = [w(7, bench(1)), w(11, bench(2)), w(14, bench(3)), w(21, bench(3))];

  it("compares a finished week with the whole week before", () => {
    const c = periodChange(list, "week", dec(14), dec(22));
    expect([c.sessions.current, c.sessions.diff, c.volume.diff, c.first]).toEqual([1, -1, 0, false]);
    expect(c.caption).toBe("Compared with the week before");
  });

  it("compares a week still running with the same stretch of last week", () => {
    const c = periodChange(list, "week", dec(14), dec(15));
    expect(c.sessions.diff).toBe(0); // the 7th only, not the 11th
    expect(c.caption).toBe("Compared with this point last week");
  });

  it("words months and has nothing to compare in the first period", () => {
    expect(periodChange(list, "month", dec(1), dec(22)).caption).toBe("Compared with this point in November");
    expect(periodChange(list, "month", dec(1), new Date(2027, 0, 5)).caption).toBe("Compared with November");
    expect(periodChange(list, "month", dec(1), dec(22)).first).toBe(true);
    expect(periodChange([], "week", dec(14), dec(22)).first).toBe(true);
  });
});

describe("periodWins", () => {
  const wins = (list: WorkoutLite[]) => periodWins(list, dec(14), dec(21));

  it("finds weight, reps and volume records, records first", () => {
    const got = wins([
      w(7, { up: sets(3, 9, 45), vol: sets(3, 8, 100), reps: sets(3, 8, 55), heavy: sets(3, 8, 60) }),
      w(1, { up: sets(3, 12, 50) }),
      w(15, { up: sets(3, 10, 45), vol: sets(4, 8, 100), reps: sets(3, 10, 55), heavy: sets(3, 8, 62.5) }),
    ]);
    expect(got).toEqual([
      { exerciseId: "heavy", record: true, type: "weight", by: 2.5 },
      { exerciseId: "reps", record: true, type: "reps", by: 2 },
      { exerciseId: "vol", record: true, type: "volume", by: 800 },
      { exerciseId: "up", record: false, type: "reps", by: 1 },
    ]);
  });

  it("up on last time also counts a heavier set that is no record", () => {
    expect(wins([w(1, bench(5, 8, 70)), w(7, bench(3, 8, 60)), w(15, bench(3, 8, 65))])).toEqual([{ exerciseId: "bench", record: false, type: "weight", by: 5 }]);
  });

  it("counts more reps on a lift without weight", () => {
    expect(wins([w(7, { pullups: sets(3, 7, 0) }), w(15, { pullups: sets(3, 9, 0) })])).toEqual([{ exerciseId: "pullups", record: true, type: "reps", by: 2 }]);
  });

  it("measures a lift first done in the period against its first session, and the very first time is no win", () => {
    expect(wins([w(14, bench(3))])).toEqual([]);
    expect(wins([w(14, bench(3)), w(16, bench(3, 8, 65))])).toEqual([{ exerciseId: "bench", record: true, type: "weight", by: 5 }]);
  });

  it("ignores warm-ups, cardio, later workouts and lifts that did not go up", () => {
    const run = (sec: number) => ({ run: [{ reps: 0, weight: 0, duration_sec: sec, distance_km: 3 }] });
    expect(
      wins([w(7, { ...bench(3), ...run(600) }), w(15, { bench: [{ reps: 5, weight: 100, is_warmup: true }, ...sets(3, 8, 60)], ...run(900) }), w(22, bench(3, 8, 90))]),
    ).toEqual([]);
  });
});

describe("weekMuscles", () => {
  const list = [w(1, { row: sets(6, 8, 50) }), w(8, bench(3)), w(15, { ...bench(4), row: sets(6, 8, 50) })];

  it("splits short and reached muscles, small ones last, and counts weeks in a row", () => {
    const { missed, hit } = weekMuscles(list, dec(14), 1, muscleOf, targets);
    expect(missed).toEqual([
      { muscle: "Chest", done: 4, target: 6, streak: 3 },
      { muscle: "Triceps", done: 2, target: 4, streak: 3 },
      { muscle: "Neck", done: 0, target: 8, streak: 3 },
    ]);
    expect(hit).toEqual([{ muscle: "Back", done: 6, target: 6, streak: 0 }]);
  });

  it("starts the count again after a week on target and leaves out muscles with no target", () => {
    const { missed } = weekMuscles(list, dec(7), 1, muscleOf, { Back: 6, Chest: 0 });
    expect(missed).toEqual([{ muscle: "Back", done: 0, target: 6, streak: 1 }]);
  });
});

describe("monthMuscles", () => {
  it("averages the finished weeks that mostly fall in the month", () => {
    // 30 Nov - 6 Dec belongs to December; 28 Dec - 3 Jan does too (4 days).
    const list = [w(new Date(2026, 10, 30, 10), bench(6)), w(8, bench(2)), w(15, bench(1)), w(22, bench(6))];
    const whole = monthMuscles(list, dec(1), 1, muscleOf, { Chest: 6 }, new Date(2027, 0, 10));
    expect(whole).toEqual({ weeks: 5, rows: [{ muscle: "Chest", avg: 3, target: 6, hit: 2 }] });
    // Running month: only the 3 weeks that are over.
    expect(monthMuscles(list, dec(1), 1, muscleOf, { Chest: 6 }, dec(22))).toEqual({ weeks: 3, rows: [{ muscle: "Chest", avg: 3, target: 6, hit: 1 }] });
  });

  it("skips weeks before the first workout, puts reached muscles last and waits for a full week", () => {
    const list = [w(15, { ...bench(6), row: sets(2, 8, 50) })];
    const { weeks, rows } = monthMuscles(list, dec(1), 1, muscleOf, { Chest: 6, Back: 6 }, dec(22));
    expect(weeks).toBe(1);
    expect(rows.map((r) => r.muscle)).toEqual(["Back", "Chest"]);
    expect(monthMuscles(list, dec(1), 1, muscleOf, targets, dec(16))).toEqual({ weeks: 0, rows: [] });
    expect(monthMuscles([], dec(1), 1, muscleOf, targets, dec(22)).weeks).toBe(0);
  });

  it("never rounds a short muscle up to its target", () => {
    expect(setsDone(10.96)).toBe("10.9");
    expect(setsDone(11)).toBe("11");
    expect(setsDone(5.5)).toBe("5.5");
  });
});

describe("musclesTrained and roleMapData", () => {
  it("credits volume and sets, without cardio or other weeks", () => {
    const got = musclesTrained([w(15, { ...bench(4), row: [{ reps: 0, weight: 0, duration_sec: 60 }] }), w(8, bench(9))], dec(14), dec(21), muscleOf);
    expect(got.map((m) => [m.muscle, m.primary, m.sets, m.volume])).toEqual([
      ["Chest", true, 4, 1920],
      ["Triceps", false, 2, 960],
    ]);
  });

  it("primary wins on a shared body part; unknown groups are skipped", () => {
    const got = roleMapData(["Back"], ["Lats", "Triceps", "Chest", "Nope"], "posterior");
    expect(got.map((d) => d.muscles[0])).toEqual(["upper-back", "upper-back", "triceps"]);
    expect(roleMapData(["Back"], ["Chest"], "anterior").map((d) => d.muscles[0])).toEqual(["chest"]);
  });
});

describe("stalledLifts", () => {
  const now = dec(21, 12);
  const ago = (d: number) => new Date(now.getTime() - d * 864e5);
  const flat = [45, 38, 31, 24, 17, 10, 3].map((d) => w(ago(d), bench(3, 10, 80)));

  it("reads the lift as it stood, with its latest sets and trend", () => {
    const [l] = stalledLifts(flat, now);
    expect([l.plateau.exerciseId, l.plateau.weeks, l.weight, l.reps, l.trend.length, l.recent.length]).toEqual(["bench", 4, 80, 10, 7, 3]);
  });

  it("does not look at workouts after the date", () => {
    const later = [...flat, w(ago(1), bench(3, 10, 100))];
    expect(stalledLifts(later, now)).toEqual([]);
    expect(stalledLifts(later, ago(2))[0].plateau.weeks).toBe(4);
    expect(stalledLifts(flat, ago(20))).toEqual([]);
  });

  it("uses reps for the trend of a lift without weight, longest stall first", () => {
    const list = [66, 59, 52, 45, 38, 31, 24, 17, 10, 3].map((d) => w(ago(d), { pushups: sets(3, 9, 0), ...(d <= 45 ? bench(3, 10, 80) : {}) }));
    const got = stalledLifts(list, now);
    expect(got.map((l) => l.plateau.exerciseId)).toEqual(["pushups", "bench"]);
    expect(got[0].trend).toEqual(Array(8).fill(9));
  });
});
