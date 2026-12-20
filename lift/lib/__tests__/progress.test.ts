import { describe, expect, it } from "vitest";
import {
  cardioSeries,
  dayKey,
  exerciseSeries,
  filterByRange,
  fmtCardioChange,
  fmtCardioValue,
  isBodyweightHistory,
  isoWeek,
  monthGrid,
  periodStats,
  weeklyBuckets,
  weeksForRange,
  workoutTitle,
  type WorkoutLite,
} from "../progress";

const w = (id: string, iso: string, volume: number, mins = 60, sets = 3, exercise = "bench"): WorkoutLite => ({
  id,
  started_at: iso,
  ended_at: new Date(Date.parse(iso) + mins * 60000).toISOString(),
  notes: null,
  volume,
  setCount: sets,
  exercises: [{ exercise_id: exercise, sets: Array.from({ length: sets }, () => ({ reps: 10, weight: 50 })) }],
});

// Local-time ISO helper so tests don't depend on the machine's timezone.
const at = (y: number, m: number, d: number, h = 18) => new Date(y, m - 1, d, h).toISOString();
const NOW = new Date(2026, 9, 14, 12); // Wed 14 Oct 2026

describe("weekly buckets", () => {
  const ws = [
    w("a", at(2026, 10, 12), 1000, 60), // Mon this week
    w("b", at(2026, 10, 14), 500, 30), // Wed this week
    w("c", at(2026, 10, 5), 2000, 90), // last week
  ];

  it("sums volume, counts workouts, and totals duration in minutes per week", () => {
    const vol = weeklyBuckets(ws, 3, "volume", 1, NOW);
    expect(vol.map((b) => b.value)).toEqual([0, 2000, 1500]);
    expect(weeklyBuckets(ws, 3, "workouts", 1, NOW).map((b) => b.value)).toEqual([0, 1, 2]);
    expect(weeklyBuckets(ws, 3, "duration", 1, NOW).map((b) => b.value)).toEqual([0, 90, 90]);
  });

  it("labels weeks oldest → newest", () => {
    const b = weeklyBuckets(ws, 2, "volume", 1, NOW);
    expect(b[1].label).toBe("12 Oct - 18 Oct");
    expect(b[0].label).toBe("5 Oct - 11 Oct");
  });

  it("'all time' spans from the first workout", () => {
    const old = [w("x", at(2026, 8, 3), 1)];
    expect(weeksForRange("all", old, 1, NOW)).toBe(11);
    expect(weeksForRange("all", [], 1, NOW)).toBe(5);
    expect(weeksForRange("3m", old, 1, NOW)).toBe(13);
  });
});

describe("period stats", () => {
  it("credits working sets to muscles and ignores warm-ups", () => {
    const x = w("a", at(2026, 10, 12), 1500, 60, 3, "bench");
    x.exercises[0].sets.push({ reps: 15, weight: 20, is_warmup: true });
    const s = periodStats([x], new Date(2026, 9, 12), new Date(2026, 9, 19), (id) => (id === "bench" ? ["Chest", "Triceps"] : []));
    expect(s.sessions).toBe(1);
    expect(s.sets_by_muscle).toEqual({ Chest: 3, Triceps: 3 });
    expect(s.duration_sec).toBe(3600);
    expect(s.volume).toBe(1500);
  });

  it("does not credit cardio logged as time and distance to muscles; older cardio as kg x reps still counts", () => {
    const x = w("a", at(2026, 10, 12), 0, 60, 0, "bike");
    x.exercises[0].sets.push({ reps: 0, weight: 0, duration_sec: 1200, distance_km: 6 }, { reps: 20, weight: 0 });
    const s = periodStats([x], new Date(2026, 9, 12), new Date(2026, 9, 19), () => ["Quads"]);
    expect(s.sets_by_muscle).toEqual({ Quads: 1 });
    expect(s.sessions).toBe(1);
  });

  it("excludes workouts outside the range", () => {
    const s = periodStats([w("a", at(2026, 10, 5), 1)], new Date(2026, 9, 12), new Date(2026, 9, 19), () => ["Chest"]);
    expect(s.sessions).toBe(0);
    expect(s.sets_by_muscle).toEqual({});
  });
});

describe("exercise series", () => {
  const sessions = [
    { workout: { started_at: at(2026, 10, 8) }, sets: [{ reps: 10, weight: 60 }, { reps: 8, weight: 65 }] },
    { workout: { started_at: at(2026, 9, 1) }, sets: [{ reps: 10, weight: 50 }, { reps: 5, weight: 100, is_warmup: true }] },
  ];

  it("one point per session, oldest first, warm-ups ignored", () => {
    expect(exerciseSeries(sessions, "weight").map((p) => p.value)).toEqual([50, 65]);
    expect(exerciseSeries(sessions, "reps").map((p) => p.value)).toEqual([10, 10]);
    expect(exerciseSeries(sessions, "volume").map((p) => p.value)).toEqual([500, 1120]);
    expect(exerciseSeries(sessions, "e1rm").map((p) => p.value)).toEqual([66.7, 82.3]);
  });

  it("the est. 1RM counts a logged RIR", () => {
    const rated = [{ workout: { started_at: at(2026, 10, 8) }, sets: [{ reps: 8, weight: 60, rir: 2 }] }];
    expect(exerciseSeries(rated, "e1rm").map((p) => p.value)).toEqual([80]);
  });

  it("filters by range", () => {
    const pts = exerciseSeries(sessions, "weight");
    expect(filterByRange(pts, "1m", NOW)).toHaveLength(1);
    expect(filterByRange(pts, "all", NOW)).toHaveLength(2);
  });
});

describe("bodyweight history", () => {
  const s = (...sets: { reps: number; weight: number; is_warmup?: boolean }[]) => ({ sets });

  it("is bodyweight when no working set in any session has weight", () => {
    expect(isBodyweightHistory([s({ reps: 8, weight: 0 }), s({ reps: 10, weight: 0 }, { reps: 9, weight: 0 })])).toBe(true);
  });

  it("ignores weighted warm-ups", () => {
    expect(isBodyweightHistory([s({ reps: 5, weight: 10, is_warmup: true }, { reps: 8, weight: 0 })])).toBe(true);
  });

  it("is weighted when any working set in any session has weight", () => {
    expect(isBodyweightHistory([s({ reps: 8, weight: 0 }), s({ reps: 6, weight: 5 })])).toBe(false);
  });
});

describe("calendar + titles", () => {
  it("builds whole weeks for a month", () => {
    const oct = monthGrid(2026, 9, 1); // October 2026 starts on a Thursday
    expect(oct).toHaveLength(35);
    expect(dayKey(oct[0])).toBe("2026-09-28");
    expect(dayKey(oct[34])).toBe("2026-11-01");
    const octSun = monthGrid(2026, 9, 0);
    expect(dayKey(octSun[0])).toBe("2026-09-27");
  });

  it("ISO week numbers", () => {
    expect(isoWeek(new Date(2026, 9, 14))).toBe(42);
    expect(isoWeek(new Date(2026, 0, 1))).toBe(1);
  });

  it("titles by time of day, unless named", () => {
    expect(workoutTitle({ started_at: at(2026, 10, 8, 7), notes: null })).toBe("Morning workout");
    expect(workoutTitle({ started_at: at(2026, 10, 8, 14), notes: null })).toBe("Afternoon workout");
    expect(workoutTitle({ started_at: at(2026, 10, 8, 19), notes: null })).toBe("Evening workout");
    expect(workoutTitle({ started_at: at(2026, 10, 8, 19), notes: "Leg day" })).toBe("Leg day");
  });
});

describe("cardio series", () => {
  const cs = (d: string, sets: { duration_sec?: number; distance_km?: number; is_warmup?: boolean }[]) => ({
    workout: { started_at: d },
    sets: sets.map((x) => ({ reps: 0, weight: 0, ...x })),
  });
  const sessions = [
    cs(at(2026, 10, 8), [{ duration_sec: 1500, distance_km: 5 }, { duration_sec: 300, distance_km: 1 }]),
    cs(at(2026, 9, 1), [{ duration_sec: 1800, distance_km: 5 }, { duration_sec: 600, distance_km: 3, is_warmup: true }]),
    cs(at(2026, 9, 5), [{ duration_sec: 900 }]),
    cs(at(2026, 9, 6), [{ distance_km: 2 }]),
    cs(at(2026, 9, 7), [{ duration_sec: 0, distance_km: 0 }]),
  ];

  it("distance sums km per session, oldest first, warm-ups and empty sessions ignored", () => {
    expect(cardioSeries(sessions, "distance").map((p) => p.value)).toEqual([5, 2, 6]);
  });

  it("time sums minutes per session", () => {
    expect(cardioSeries(sessions, "time").map((p) => p.value)).toEqual([30, 15, 30]);
  });

  it("pace is seconds per km and skips sessions without both", () => {
    expect(cardioSeries(sessions, "pace").map((p) => p.value)).toEqual([360, 300]);
  });

  it("rounds distance to 2 decimals", () => {
    expect(cardioSeries([cs(at(2026, 9, 1), [{ distance_km: 1.234 }, { distance_km: 2.222 }])], "distance")[0].value).toBe(3.46);
  });

  it("formats values and changes", () => {
    expect(fmtCardioValue("distance", 6.2)).toBe("6.2 km");
    expect(fmtCardioValue("time", 32)).toBe("32 min");
    expect(fmtCardioValue("time", 65)).toBe("1h 05m");
    expect(fmtCardioValue("pace", 330)).toBe("5:30 /km");
    expect(fmtCardioChange("distance", 1.5)).toBe("+1.5 km");
    expect(fmtCardioChange("distance", -1)).toBe("-1 km");
    expect(fmtCardioChange("time", -5)).toBe("-5 min");
    expect(fmtCardioChange("time", 70)).toBe("+1h 10m");
    expect(fmtCardioChange("pace", -41)).toBe("-0:41 /km");
    expect(fmtCardioChange("pace", 5)).toBe("+0:05 /km");
  });
});
