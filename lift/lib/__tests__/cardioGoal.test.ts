import { describe, expect, it } from "vitest";
import {
  cardioHistory,
  cardioWeek,
  cleanCardioMinutes,
  DEFAULT_CARDIO_MINUTES,
  DOUBLE_IDS,
  MAX_CARDIO_MINUTES,
  parseCardioMinutes,
} from "../cardioGoal";
import { CARDIO_IDS } from "../cardio";

// Week of Mon 12 Oct 2026 (local).
const FROM = new Date(2026, 9, 12);
const TO = new Date(2026, 9, 19);

type S = { duration_sec?: number | null; distance_km?: number | null };
const w = (day: Date, ...exercises: [string, S[]][]) => ({
  started_at: day.toISOString(),
  exercises: exercises.map(([exercise_id, sets]) => ({ exercise_id, sets })),
});
const at = (d: number, h = 9) => new Date(2026, 9, d, h);

describe("cardioWeek", () => {
  it("is zero with no workouts", () => {
    expect(cardioWeek([], FROM, TO)).toEqual({ minutes: 0, km: 0 });
  });

  it("sums cardio minutes and km across workouts and sets", () => {
    const r = cardioWeek(
      [
        w(at(12), ["Bicycling", [{ duration_sec: 1200, distance_km: 8 }, { duration_sec: 600, distance_km: 2.2 }]]),
        w(at(15), ["Elliptical_Trainer", [{ duration_sec: 1800 }]]),
      ],
      FROM,
      TO,
    );
    expect(r).toEqual({ minutes: 60, km: 10.2 });
  });

  it("counts running and rope jumping minutes double, but never their km", () => {
    const r = cardioWeek(
      [w(at(13), ["Running_Treadmill", [{ duration_sec: 1200, distance_km: 4 }]], ["Rope_Jumping", [{ duration_sec: 300 }]], ["Jogging_Treadmill", [{ duration_sec: 600, distance_km: 1.5 }]])],
      FROM,
      TO,
    );
    // (20 + 5 + 10) * 2 = 70 minutes; 4 + 1.5 km.
    expect(r).toEqual({ minutes: 70, km: 5.5 });
  });

  it("counts trail running/walking, sprints and the rest once", () => {
    for (const id of CARDIO_IDS.filter((x) => !DOUBLE_IDS.includes(x))) {
      expect(cardioWeek([w(at(13), [id, [{ duration_sec: 600 }]])], FROM, TO).minutes).toBe(10);
    }
  });

  it("ignores strength exercises, even with a time logged", () => {
    expect(cardioWeek([w(at(13), ["Barbell_Squat", [{ duration_sec: 600, distance_km: 1 }]])], FROM, TO)).toEqual({ minutes: 0, km: 0 });
  });

  it("uses the week boundaries: from is in, to is out", () => {
    const set: [string, S[]] = ["Bicycling", [{ duration_sec: 600, distance_km: 1 }]];
    const r = cardioWeek([w(FROM, set), w(new Date(TO.getTime() - 1), set), w(TO, set), w(new Date(FROM.getTime() - 1), set)], FROM, TO);
    expect(r).toEqual({ minutes: 20, km: 2 });
  });

  it("counts distance-only sets toward km, and skips null, missing and negative values", () => {
    const r = cardioWeek(
      [w(at(14), ["Skating", [{ distance_km: 3 }, { duration_sec: null, distance_km: null }, {}, { duration_sec: -600, distance_km: -2 }]])],
      FROM,
      TO,
    );
    expect(r).toEqual({ minutes: 0, km: 3 });
  });

  it("rounds minutes down so a goal is never shown met early, and km to 2 places", () => {
    const r = cardioWeek([w(at(14), ["Stairmaster", [{ duration_sec: 89, distance_km: 0.333 }, { distance_km: 0.333 }]])], FROM, TO);
    expect(r).toEqual({ minutes: 1, km: 0.67 });
  });
});

describe("DOUBLE_IDS", () => {
  it("are all cardio exercises: running and rope jumping", () => {
    expect([...DOUBLE_IDS]).toEqual(["Jogging_Treadmill", "Running_Treadmill", "Rope_Jumping"]);
    for (const id of DOUBLE_IDS) expect(CARDIO_IDS).toContain(id);
  });
});

describe("cleanCardioMinutes", () => {
  it("keeps a whole number in range", () => {
    expect(cleanCardioMinutes(1)).toBe(1);
    expect(cleanCardioMinutes(200)).toBe(200);
    expect(cleanCardioMinutes(MAX_CARDIO_MINUTES)).toBe(MAX_CARDIO_MINUTES);
  });

  it("falls back to 150 for anything else", () => {
    for (const v of [undefined, null, "200", 0, -5, 2.5, NaN, Infinity, MAX_CARDIO_MINUTES + 1, {}]) {
      expect(cleanCardioMinutes(v)).toBe(DEFAULT_CARDIO_MINUTES);
    }
    expect(DEFAULT_CARDIO_MINUTES).toBe(150);
  });
});

describe("parseCardioMinutes", () => {
  it("reads whole minutes, trimmed", () => {
    expect(parseCardioMinutes("200")).toBe(200);
    expect(parseCardioMinutes(" 75 ")).toBe(75);
    expect(parseCardioMinutes("1")).toBe(1);
    expect(parseCardioMinutes(String(MAX_CARDIO_MINUTES))).toBe(MAX_CARDIO_MINUTES);
  });

  it("refuses empty, zero, too big, decimals, signs and text", () => {
    for (const t of ["", "  ", "0", String(MAX_CARDIO_MINUTES + 1), "99999", "2.5", "-10", "+10", "1e2", "abc", "10 min"]) {
      expect(parseCardioMinutes(t)).toBeNull();
    }
  });
});

describe("cardioHistory", () => {
  // "Now" is Wed 14 Oct 2026; Monday weeks start 12 Oct, Sunday weeks start 11 Oct.
  const NOW = new Date(2026, 9, 14, 12);
  const run = (day: number, sec: number) => w(new Date(2026, 9, day, 9), ["Running_Treadmill", [{ duration_sec: sec, distance_km: 5 }]]);
  const bike = (day: number, sec: number) => w(new Date(2026, 9, day, 9), ["Bicycling", [{ duration_sec: sec }]]);

  it("returns weeks oldest first, ending with the current week", () => {
    const h = cardioHistory([], 150, 3, 1, NOW);
    expect(h.weeks.map((x) => x.start.getDate())).toEqual([28, 5, 12]);
    expect(h.weeks.map((x) => x.current)).toEqual([false, false, true]);
    expect(h.weeks[2].range).toBe("12-18 Oct");
    expect(h.weeks[0].range).toBe("28 Sep - 4 Oct");
  });

  it("buckets by the Monday week start", () => {
    // Sun 11 Oct belongs to the previous week when weeks start Monday.
    const h = cardioHistory([bike(11, 1800), bike(12, 600)], 150, 2, 1, NOW);
    expect(h.weeks.map((x) => x.minutes)).toEqual([30, 10]);
  });

  it("buckets by the Sunday week start", () => {
    const h = cardioHistory([bike(11, 1800), bike(10, 600)], 150, 2, 0, NOW);
    expect(h.weeks.map((x) => x.minutes)).toEqual([10, 30]);
    expect(h.weeks[1].start.getDate()).toBe(11);
  });

  it("counts running double and keeps km plain", () => {
    const h = cardioHistory([run(13, 1800)], 150, 1, 1, NOW);
    expect(h.weeks[0].minutes).toBe(60);
    expect(h.weeks[0].km).toBe(5);
    expect(h.thisWeek).toBe(60);
    expect(h.thisWeekKm).toBe(5);
  });

  it("leaves the current week out of hit and past, and met means at least the goal", () => {
    const h = cardioHistory([bike(5, 9000), bike(6, 0), bike(12, 9000)], 150, 3, 1, NOW);
    expect(h.weeks.map((x) => x.met)).toEqual([false, true, true]);
    expect(h.past).toBe(2);
    expect(h.hit).toBe(1);
    const exact = cardioHistory([bike(5, 8999)], 150, 2, 1, NOW);
    expect(exact.weeks[0].met).toBe(false);
    expect(cardioHistory([bike(5, 9000)], 150, 2, 1, NOW).weeks[0].met).toBe(true);
  });

  it("has no completed weeks for a one-week range", () => {
    const h = cardioHistory([], 150, 1, 1, NOW);
    expect(h.past).toBe(0);
    expect(h.hit).toBe(0);
  });
});
