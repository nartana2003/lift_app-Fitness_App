import { describe, expect, it } from "vitest";
import catalogue from "../../data/exercises.json";
import type { Exercise } from "../exercises";
import { swapOptions } from "../swap";
import { e1rm as e1rmOf } from "../prs";
import { FATIGUE_ADVICE, detectPlateau, type SessionPoint } from "../plateau";

const all = catalogue as unknown as Exercise[];
const byName = (n: string) => all.find((e) => e.name === n)!;

describe("swapOptions", () => {
  const legPress = byName("Leg Press");

  it("suggests exercises for the same muscle", () => {
    const picks = swapOptions(all, legPress, "variety", 5);
    expect(picks.length).toBe(5);
    expect(picks.every((p) => p.muscle_groups.some((m) => legPress.muscle_groups.includes(m)))).toBe(true);
    expect(picks.every((p) => p.id !== legPress.id)).toBe(true);
  });

  it("'machine busy' avoids machines", () => {
    const picks = swapOptions(all, legPress, "busy", 5);
    expect(picks.filter((p) => p.equipment === "Machine/Cable")).toHaveLength(0);
  });

  it("'no equipment' prefers bodyweight, dumbbells or bands", () => {
    const picks = swapOptions(all, byName("Barbell Squat"), "equipment", 4);
    expect(picks.every((p) => ["Bodyweight", "Dumbbell", "Bands"].includes(p.equipment))).toBe(true);
  });

  it("'it hurts' leans towards machines and cables", () => {
    const picks = swapOptions(all, byName("Barbell Squat"), "hurts", 4);
    expect(picks.some((p) => p.equipment === "Machine/Cable")).toBe(true);
  });
});

describe("detectPlateau", () => {
  const day = 864e5;
  const now = new Date("2026-10-15T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * day).toISOString();
  const session = (daysAgo: number, weight: number, reps = 5): SessionPoint => ({
    date: ago(daysAgo),
    sets: [{ reps, weight }],
  });

  it("flags a lift stuck for several weeks", () => {
    // The first 3-session stretch (ending 28 days ago) is the best; the latest 3 are no better 25 days later.
    const p = detectPlateau("bench", [session(42, 100), session(35, 100), session(28, 100), session(21, 100), session(10, 100), session(3, 100)], { now });
    expect(p).toMatchObject({ exerciseId: "bench", sessions: 4 });
    expect(p!.weeks).toBeGreaterThanOrEqual(3);
    expect(p!.advice).toBeTruthy();
  });

  it("doesn't flag a lift that is still improving", () => {
    expect(detectPlateau("bench", [session(28, 100), session(21, 102.5), session(14, 105), session(3, 107.5)], { now })).toBeNull();
  });

  it("needs at least three sessions", () => {
    expect(detectPlateau("bench", [session(28, 100), session(3, 100)], { now })).toBeNull();
  });

  it("ignores lifts not trained recently", () => {
    expect(detectPlateau("bench", [session(90, 100), session(80, 100), session(70, 100)], { now })).toBeNull();
  });

  it("ignores warm-ups and empty sets", () => {
    const s: SessionPoint[] = [
      { date: ago(30), sets: [{ reps: 10, weight: 200, is_warmup: true }, { reps: 5, weight: 100 }] },
      { date: ago(27), sets: [{ reps: 5, weight: 100 }] },
      { date: ago(24), sets: [{ reps: 5, weight: 100 }] },
      { date: ago(2), sets: [{ reps: 5, weight: 100 }, { reps: 0, weight: 0 }] },
    ];
    const p = detectPlateau("bench", s, { now });
    expect(p!.bestE1rm).toBe(116.7); // from the 100kg working set, not the 200kg warm-up
  });

  it("gives stronger advice the longer the stall", () => {
    const long = detectPlateau("bench", [session(55, 100), session(50, 100), session(45, 100), session(40, 100), session(20, 100), session(1, 100)], { now });
    expect(long!.advice).toMatch(/lighter week/i);
  });
  // reps 1 makes the top e1RM equal the weight, so the numbers read directly.
  const single = (daysAgo: number, e: number): SessionPoint => ({ date: ago(daysAgo), sets: [{ reps: 1, weight: e }] });

  it("one fluke high session does not cause a false plateau", () => {
    // Steady progress with one fluke 120 four weeks ago: the old single-best rule flagged this.
    const s = [single(43, 100), single(36, 102), single(29, 120), single(22, 104), single(15, 106), single(8, 108), single(1, 110)];
    expect(detectPlateau("bench", s, { now })).toBeNull();
  });

  it("compares 3-session averages and reports them", () => {
    const s = [single(43, 110), single(36, 110), single(29, 110), single(22, 100), single(15, 105), single(8, 105), single(1, 108)];
    const p = detectPlateau("bench", s, { now })!;
    expect(p).toMatchObject({ bestE1rm: 110, lastE1rm: 106, weeks: 4, sessions: 5 });
    expect(p.advice).toMatch(/rep range/);
  });

  it("does not flag when the latest 3-session average is a new best", () => {
    const s = [single(43, 110), single(36, 110), single(29, 110), single(22, 100), single(15, 110), single(8, 110), single(1, 111)];
    expect(detectPlateau("bench", s, { now })).toBeNull();
  });

  it("needs at least 4 sessions in the last 8 weeks", () => {
    expect(detectPlateau("bench", [session(50, 100), session(30, 100), session(1, 100)], { now })).toBeNull();
    // Older sessions fall outside the lookback and do not count.
    expect(detectPlateau("bench", [session(80, 100), session(70, 100), session(50, 100), session(30, 100), session(1, 100)], { now })).toBeNull();
    expect(detectPlateau("bench", [session(57, 100), session(50, 100), session(30, 100), session(1, 100)], { now })).toMatchObject({ sessions: 2 });
  });

  it("a break of 3+ weeks since the last session is not a plateau", () => {
    const s = [session(80, 100), session(70, 100), session(60, 100), session(50, 100), session(40, 100), session(22, 100)];
    expect(detectPlateau("bench", s, { now })).toBeNull();
    expect(detectPlateau("bench", s, { now: new Date(now.getTime() - 2 * day) })).not.toBeNull();
  });

  describe("RIR fatigue early warning", () => {
    const rated = (daysAgo: number, reps: number, rir: number | null, weight = 80): SessionPoint => ({
      date: ago(daysAgo),
      sets: [{ reps: 5, weight: 40, is_warmup: true }, { reps, weight, rir }, { reps: reps - 1, weight, rir: rir === null ? null : Math.max(0, rir - 1) }],
    });

    it("flags the same weight getting harder each session, even under 3 weeks", () => {
      const p = detectPlateau("bench", [rated(14, 10, 3), rated(7, 10, 2), rated(1, 10, 1)], { now })!;
      expect(p).toMatchObject({ exerciseId: "bench", weeks: 1, sessions: 3, advice: FATIGUE_ADVICE });
      expect(p.advice).toMatch(/lighter week/i);
      expect(p.lastE1rm).toBe(e1rmOf(80, 11));
    });

    it("also flags when reps dropped as RIR fell", () => {
      expect(detectPlateau("bench", [rated(14, 10, 3), rated(7, 9, 2), rated(1, 9, 1)], { now })?.advice).toBe(FATIGUE_ADVICE);
    });

    it("does not flag when reps rose, the weight changed, RIR held or RIR was not logged", () => {
      expect(detectPlateau("bench", [rated(14, 10, 3), rated(7, 11, 2), rated(1, 12, 1)], { now })).toBeNull();
      expect(detectPlateau("bench", [rated(14, 10, 3), rated(7, 10, 2, 82.5), rated(1, 10, 1, 82.5)], { now })).toBeNull();
      expect(detectPlateau("bench", [rated(14, 10, 2), rated(7, 10, 2), rated(1, 10, 1)], { now })).toBeNull();
      expect(detectPlateau("bench", [rated(14, 10, 3), rated(7, 10, null), rated(1, 10, 1)], { now })).toBeNull();
      expect(detectPlateau("bench", [rated(14, 10, null), rated(7, 10, null), rated(1, 10, null)], { now })).toBeNull();
    });

    it("only looks at the last 3 sessions and respects the break rule", () => {
      expect(detectPlateau("bench", [rated(21, 10, 1), rated(14, 10, 3), rated(7, 10, 2), rated(1, 10, 1)], { now })?.advice).toBe(FATIGUE_ADVICE);
      expect(detectPlateau("bench", [rated(40, 10, 3), rated(33, 10, 2), rated(26, 10, 1)], { now })).toBeNull();
      expect(detectPlateau("bench", [rated(7, 10, 2), rated(1, 10, 1)], { now })).toBeNull();
      // A session older than the 8-week lookback does not count towards the 3.
      expect(detectPlateau("bench", [rated(70, 10, 3), rated(7, 10, 2), rated(1, 10, 1)], { now })).toBeNull();
    });
  });

  // Sessions on these days: the first 3-session window ends 31 days ago, so a flat lift is a 4-week stall.
  const DAYS = [45, 38, 31, 24, 17, 10, 3];
  const lift = (sets: (i: number) => SessionPoint["sets"], days = DAYS): SessionPoint[] => days.map((d, i) => ({ date: ago(d), sets: sets(i) }));

  describe("reps above the 12-rep cap", () => {
    it("more reps past 12 at the same weight is progress, not a stall", () => {
      const s = lift((i) => [{ reps: [12, 12, 13, 13, 14, 14, 15][i], weight: 40 }]);
      expect(detectPlateau("curl", s, { now })).toBeNull();
      // The reported numbers would tie: e1rm() itself is unchanged.
      expect(e1rmOf(40, 12)).toBe(e1rmOf(40, 15));
    });

    it("flat at 15 reps, or fewer reps past 12, is still a stall, reported with the capped numbers", () => {
      expect(detectPlateau("curl", lift(() => [{ reps: 15, weight: 40 }]), { now })).toMatchObject({ weeks: 4, bestE1rm: 56, lastE1rm: 56, reps: null });
      expect(detectPlateau("curl", lift((i) => [{ reps: i < 3 ? 15 : 13, weight: 40 }]), { now })).toMatchObject({ weeks: 4 });
    });

    it("moving from high reps to a heavier weight is progress: the uncapped value never beats a higher capped one", () => {
      // 40 x 25 is 73.3 uncapped but 56 capped; 50 x 8 is 63.3.
      const s = lift((i) => [i < 3 ? { reps: 25, weight: 40 } : { reps: 8, weight: 50 + i }]);
      expect(detectPlateau("curl", s, { now })).toBeNull();
      // The other way round, a lower capped value with a high uncapped one is still a stall.
      expect(detectPlateau("curl", lift((i) => [i < 3 ? { reps: 8, weight: 50 } : { reps: 25, weight: 40 }]), { now })).toMatchObject({ weeks: 4, bestE1rm: 63.3, lastE1rm: 56 });
    });

    it("a lighter back-off set gaining reps does not hide a flat top set", () => {
      const s = lift((i) => [{ reps: 5, weight: 100 }, { reps: 20 + i, weight: 60 }]);
      expect(detectPlateau("bench", s, { now })).toMatchObject({ weeks: 4, bestE1rm: 116.7 });
    });

    it("equal averages with float noise are a tie", () => {
      // Same three values in rotation: the sums differ only by float error.
      const s = lift((i) => [{ reps: 1, weight: [70.1, 70.2, 70.3][i % 3] }]);
      expect(detectPlateau("bench", s, { now })).toMatchObject({ weeks: 4 });
    });
  });

  describe("lifts without weight", () => {
    const reps = (list: number[], days = DAYS) => lift((i) => [{ reps: list[i] - 1, weight: 0 }, { reps: list[i], weight: 0 }], days);

    it("flags flat best reps, in reps and with advice that names no weight", () => {
      const p = detectPlateau("pushup", reps([9, 9, 9, 9, 8, 9, 9]), { now })!;
      expect(p).toMatchObject({ weeks: 4, sessions: 5, bestE1rm: 0, lastE1rm: 0, reps: { best: 9, last: 8.7 } });
      expect(p.advice).toBe("Try a harder variation, or a different rep range, for a few weeks.");
    });

    it("gives the 3 week and 6 week advice", () => {
      expect(detectPlateau("pushup", reps([9, 9, 9, 9], [35, 30, 25, 3]), { now })).toMatchObject({ weeks: 3, advice: "Add one set, or aim for one more rep per set." });
      expect(detectPlateau("pushup", reps([9, 9, 9, 9], [55, 50, 45, 3]), { now })).toMatchObject({
        weeks: 6,
        advice: "Take an easier week (about 60% of your usual reps), then build back up.",
      });
    });

    it("does not flag rising reps (also past 12), too few sessions or a 3 week break", () => {
      expect(detectPlateau("pushup", reps([9, 9, 10, 10, 11, 11, 12]), { now })).toBeNull();
      expect(detectPlateau("pushup", reps([15, 16, 17, 18, 19, 20, 21]), { now })).toBeNull();
      expect(detectPlateau("pushup", reps([9, 9, 9], [45, 38, 3]), { now })).toBeNull();
      expect(detectPlateau("pushup", reps([9, 9, 9, 9, 9], [70, 60, 50, 40, 22]), { now })).toBeNull();
    });

    it("any weight in the lookback keeps the e1RM rule", () => {
      // One weighted session: it alone counts, so there is not enough to judge.
      expect(detectPlateau("dip", lift((i) => [{ reps: 9, weight: i === 2 ? 5 : 0 }]), { now })).toBeNull();
      // A weighted lift with a few sessions without weight is judged on the weighted ones, as before.
      const mixed = detectPlateau("dip", lift((i) => [{ reps: 5, weight: i === 4 ? 0 : 20 }]), { now })!;
      expect(mixed).toMatchObject({ weeks: 4, bestE1rm: 23.3, reps: null, sessions: 4 });
    });

    it("weight used before the lookback does not count", () => {
      const s = [{ date: ago(80), sets: [{ reps: 5, weight: 20 }] }, ...reps([9, 9, 9, 9, 9, 9, 9])];
      expect(detectPlateau("dip", s, { now })).toMatchObject({ weeks: 4, reps: { best: 9, last: 9 } });
    });

    it("falling RIR without weight is not the fatigue warning, which talks about weight", () => {
      expect(detectPlateau("pushup", [14, 7, 1].map((d, i) => ({ date: ago(d), sets: [{ reps: 10, weight: 0, rir: 3 - i }] })), { now })).toBeNull();
    });

    it("cardio is never flagged, logged as time or (old logs) as reps", () => {
      expect(detectPlateau("Rope_Jumping", lift(() => [{ reps: 0, weight: 0 }]), { now })).toBeNull();
      expect(detectPlateau("Rope_Jumping", lift(() => [{ reps: 20, weight: 0 }]), { now })).toBeNull();
      expect(detectPlateau("pushup", lift(() => [{ reps: 0, weight: 0 }]), { now })).toBeNull();
    });
  });
});
