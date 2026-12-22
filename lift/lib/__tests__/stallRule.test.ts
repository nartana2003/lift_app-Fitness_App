import { describe, expect, it } from "vitest";
import { suggest, type LoggedSession, type RepRange } from "../overload";
import { FATIGUE_ADVICE, detectPlateau, type Plateau } from "../plateau";
import { fixInProgress, followsWorkout, repTargetFor, workoutShowsStall } from "../stallRule";

const NOW = new Date("2026-10-15T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 864e5).toISOString();
const range: RepRange = { min: 8, max: 12 };
const session = (daysAgo: number, reps: number, weight: number, rir: number | null = null): LoggedSession => ({
  date: ago(daysAgo),
  sets: [{ reps: 5, weight: 200, is_warmup: true }, ...Array.from({ length: 3 }, () => ({ reps, weight, rir }))],
});
/** The same session for weeks: a 4-week stall. */
const flat = (reps: number, weight: number, days = [45, 38, 31, 24, 17, 10, 3]) => days.map((d) => session(d, reps, weight));

/** Both sides for one history, the way the two screens call them. */
function both(history: LoggedSession[], { equipment = "Barbell", highLoad = null as string | null } = {}) {
  const recent = history.slice(-3);
  const p = detectPlateau("lift", history, { now: NOW });
  const s = suggest(recent, range, equipment, ["Chest"], NOW, highLoad)!;
  return { p, s, card: !!p && followsWorkout(p, s, recent), box: workoutShowsStall(p, s, recent) };
}

describe("one rule for the card and the workout", () => {
  it("adding a rep at a 4-week stall: the workout shows the card's advice", () => {
    expect(both(flat(10, 80))).toMatchObject({ p: { weeks: 4 }, s: { weight: 80 }, card: false, box: true });
  });

  it("a high-volume hold at a 4-week stall: the same", () => {
    expect(both(flat(12, 80), { highLoad: "Chest" })).toMatchObject({ s: { held: true }, card: false, box: true });
  });

  it("a drop, going up, easing back and time off: the card follows the workout", () => {
    expect(both(flat(7, 80))).toMatchObject({ s: { weight: 75 }, card: true, box: false });
    expect(both(flat(12, 80))).toMatchObject({ s: { weight: 82.5 }, card: true, box: false });
    const tired = [45, 38, 31, 24, 17, 10, 3].map((d) => session(d, 8, 80, 0));
    expect(both(tired)).toMatchObject({ s: { weight: 77.5 }, card: true, box: false });
    expect(both(flat(10, 80, [58, 51, 44, 37, 30, 23, 16]))).toMatchObject({ s: { timeOff: true }, card: true, box: false });
    // A light weight that rounds back to itself still starts lighter in reps.
    expect(both(flat(10, 5, [58, 51, 44, 37, 30, 23, 16]), { equipment: "Dumbbell" })).toMatchObject({ s: { timeOff: true, weight: 5 }, card: true, box: false });
  });

  it("under 4 weeks the workout keeps its suggestion", () => {
    expect(both(flat(10, 80, [36, 31, 26, 14, 3]))).toMatchObject({ p: { weeks: 3 }, card: false, box: false });
  });

  it("the fatigue rule counts from any week, unless the workout already eases back", () => {
    const h = [session(14, 10, 80, 5), session(7, 10, 80, 4), session(1, 9, 80, 3)];
    const r = both(h);
    expect(r.p).toMatchObject({ weeks: 1, advice: FATIGUE_ADVICE });
    // Reps to spare: this suggestion holds or adds weight; judge the rule on a same-weight one.
    expect(workoutShowsStall(r.p, { sets: 3, reps: 10, weight: 80, reason: "" }, h)).toBe(true);
    expect(workoutShowsStall(r.p, { sets: 3, reps: 8, weight: 77.5, reason: "" }, h)).toBe(false);
  });

  it("time off wins on both sides for a short stall without weight, the stall from 4 weeks", () => {
    const short = both(flat(9, 0, [51, 46, 41, 29, 18]), { equipment: "Bodyweight" });
    expect(short).toMatchObject({ p: { weeks: 3 }, s: { timeOff: true }, card: true, box: false });
    const long = both(flat(9, 0, [58, 51, 44, 37, 30, 23, 16]), { equipment: "Bodyweight" });
    expect(long).toMatchObject({ p: { weeks: 4 }, s: { timeOff: true }, card: false, box: true });
  });

  it("a lift without weight otherwise keeps its own advice, shown in the workout from 4 weeks", () => {
    expect(both(flat(9, 0), { equipment: "Bodyweight" })).toMatchObject({ p: { reps: { best: 9 } }, card: false, box: true });
    expect(both(flat(9, 0, [36, 31, 26, 14, 3]), { equipment: "Bodyweight" })).toMatchObject({ p: { weeks: 3 }, card: false, box: false });
  });

  it("nothing without a stall, a suggestion or a working set", () => {
    const { p } = both(flat(10, 80)) as { p: Plateau };
    const s = { sets: 3, reps: 8, weight: 75, reason: "" };
    expect(workoutShowsStall(null, s, [])).toBe(false);
    expect(workoutShowsStall(p, null, [])).toBe(false);
    expect(followsWorkout(p, null, [])).toBe(false);
    expect(followsWorkout(p, s, [{ date: ago(1), sets: [{ reps: 0, weight: 0 }] }])).toBe(false);
  });
});

describe("fixInProgress", () => {
  const rec = (applied: number, until: number) => ({ bench: { applied_at: ago(applied), until: ago(until) } });
  it("is true for 4 weeks after applying, or while a longer fix runs", () => {
    expect(fixInProgress(rec(27, 20), "bench", NOW)).toBe(true);
    expect(fixInProgress(rec(29, 20), "bench", NOW)).toBe(false);
    expect(fixInProgress(rec(35, -7), "bench", NOW)).toBe(true);
  });
  it("is false for another lift, nothing saved or a malformed record", () => {
    expect(fixInProgress(rec(1, -7), "squat", NOW)).toBe(false);
    for (const v of [undefined, null, "x", { bench: null }, { bench: { applied_at: 5, until: "soon" } }]) expect(fixInProgress(v, "bench", NOW)).toBe(false);
  });
});

describe("repTargetFor", () => {
  const r = (id: string, exercise_id: string, target_reps: string) => ({ id, exercises: [{ exercise_id, target_reps }] });
  const list = [r("new", "bench", "3-5"), r("old", "bench", "10-15"), r("legs", "squat", "5")];
  it("prefers the last session's routine, then the newest one with the lift", () => {
    expect(repTargetFor(undefined, list, "bench", "old")).toBe("10-15");
    expect(repTargetFor(undefined, list, "bench", null)).toBe("3-5");
    expect(repTargetFor(undefined, list, "bench", "legs")).toBe("3-5");
    expect(repTargetFor(undefined, list, "row", "old")).toBeUndefined();
  });
  it("the running workout's own target wins", () => {
    expect(repTargetFor("6-8", list, "bench", "old")).toBe("6-8");
  });
});

describe("suggestion reasons with a weight format", () => {
  it("formats every weight, and stays a plain kg number by default", () => {
    const lb = (kg: number) => `${kg * 2}u`;
    const say = (h: LoggedSession[], f?: (kg: number) => string, load: string | null = null) => suggest(h, range, "Barbell", [], NOW, load, f)!.reason;
    expect(say(flat(7, 80))).toBe("Missed 8 reps in 3 of the last 3 sessions. Drop to 75 and rebuild.");
    expect(say(flat(7, 80), lb)).toBe("Missed 8 reps in 3 of the last 3 sessions. Drop to 150u and rebuild.");
    expect(say(flat(12, 80), lb)).toBe("Hit 12 on every set. Go up to 165u.");
    expect(say(flat(12, 80), lb, "Chest")).toBe("High chest volume this week. Hold at 160u.");
    expect(say([session(3, 7, 80)], lb)).toBe("Stay at 160u and aim for 8+ reps on every set.");
    expect(say([session(3, 8, 80, 0)], lb)).toBe("Little left in the tank at 160u. Ease to 155u.");
    expect(say([session(3, 10, 80, 4)], lb)).toBe("Reps to spare at 160u. Go up to 165u.");
    expect(say([session(9, 10, 80), session(6, 9, 80), session(3, 8, 80)], lb)).toBe("Estimated strength fell 3 sessions in a row. Drop to 150u and rebuild.");
  });
});
