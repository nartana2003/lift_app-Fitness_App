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
});
