import { describe, expect, it } from "vitest";
import { lastDays } from "../day";
import { answeredLately, fullDays, LEARN_DAYS, learnGoal, type LearnInput } from "../learn";

const today = "2026-12-30";
const past = lastDays(today, LEARN_DAYS + 1).slice(0, -1);
const man = { gender: "male" as const, birth_date: "1996-01-01", weight: 80, height: 180 };
/** A weigh-in every third day on a straight line, `perWeek` kg a week. */
const line = (perWeek: number, every = 3) => past.filter((_, i) => i % every === 0).map((date) => ({ date, value: 80 + (perWeek / 7) * past.indexOf(date) }));
const eat = (kcal: number, n = LEARN_DAYS) => past.map((date, i) => ({ date, kcal: i < n ? kcal : undefined }));
const learn = (over: Partial<LearnInput> = {}) => learnGoal({ days: eat(2400), weights: line(-0.25), body: man, goalType: "fat_loss", current: 2050, today, ...over });

describe("learnGoal", () => {
  it("adds back the energy of the weight lost, then applies the training goal", () => {
    // 0.25 kg a week is 275 kcal a day: 2,400 + 275 = 2,675, less 15% = 2,274.
    const r = learn();
    expect(r).toMatchObject({ status: "ready", burn: 2675, eaten: 2400, goal: 2275 });
    expect((r as { perWeek: number }).perWeek).toBeCloseTo(-0.25);
  });

  it("takes off the energy of weight gained, and a steady weight means eating what is burned", () => {
    expect(learn({ weights: line(0.25), goalType: "general", current: 2150 })).toMatchObject({ burn: 2125, status: "right" });
    expect(learn({ weights: line(0), goalType: "general", current: 2200 })).toMatchObject({ burn: 2400, goal: 2400, status: "ready" });
    expect(learn({ weights: line(0), goalType: "build_muscle", current: 2500 })).toMatchObject({ goal: 2650 });
  });

  it("says the goal is right when it is close", () => {
    expect(learn({ current: 2275 })).toMatchObject({ status: "right" });
    expect(learn({ current: 2225 })).toMatchObject({ status: "right" });
  });

  it("moves the goal at most 250 at a time, and freely when there is none", () => {
    expect(learn({ current: 1700 })).toMatchObject({ goal: 1950 });
    expect(learn({ current: 3000 })).toMatchObject({ goal: 2750 });
    expect(learn({ current: null })).toMatchObject({ status: "ready", goal: 2275 });
  });

  it("never goes under 1,500, or 1,200 for a woman", () => {
    const small = { birth_date: "1966-01-01", weight: 50, height: 155 };
    expect(learn({ days: eat(1500), weights: line(0), body: { ...small, gender: "male" }, current: 1500 })).toMatchObject({ goal: 1500 });
    expect(learn({ days: eat(1300), weights: line(0), body: { ...small, gender: "female" }, current: 1100 })).toMatchObject({ goal: 1200 });
  });

  it("does not cut calories for someone underweight", () => {
    expect(learn({ days: eat(2000), weights: line(0), body: { ...man, weight: 55 }, current: 2000 })).toMatchObject({ goal: 2000 });
  });

  it("waits for enough full days and weigh-ins, three weeks apart", () => {
    expect(learn({ days: eat(2400, 13) })).toEqual({ status: "learning", fullDays: 13, weighIns: 10, spread: true });
    expect(learn({ weights: line(-0.25).slice(0, 5) })).toMatchObject({ status: "learning", weighIns: 5 });
    expect(learn({ weights: line(-0.25, 1).slice(-7) })).toMatchObject({ status: "learning", weighIns: 7, spread: false });
    expect(learn({ days: [], weights: [] })).toEqual({ status: "learning", fullDays: 0, weighIns: 0, spread: false });
  });

  it("leaves out weigh-ins from before the four weeks", () => {
    expect(learn({ weights: [...line(-0.25).slice(0, 5), { date: "2026-10-01", value: 95 }] })).toMatchObject({ weighIns: 5 });
  });

  it("suggests nothing when the numbers cannot be right", () => {
    // 1,200 a day at a steady 80 kg is under the resting energy: food is missing.
    expect(learn({ days: eat(1200), weights: line(0) })).toEqual({ status: "unsure", low: true });
    expect(learn({ days: eat(3500), weights: line(-2) })).toEqual({ status: "unsure", low: false });
  });

  it("is not for anyone under 18 or with details missing, and works without a listed sex", () => {
    expect(learn({ body: { ...man, birth_date: "2010-01-01" } })).toBeUndefined();
    expect(learn({ body: { ...man, birth_date: "" } })).toBeUndefined();
    expect(learn({ body: { ...man, weight: undefined } })).toBeUndefined();
    expect(learn({ body: { ...man, gender: "other" } })).toMatchObject({ status: "ready", goal: 2275 });
  });
});

describe("fullDays", () => {
  it("skips days with nothing, almost nothing or under half the usual", () => {
    const kcal = [2400, 2300, 2500, 900, 300, undefined, 2400];
    expect(fullDays(kcal.map((k, i) => ({ date: past[i], kcal: k })))).toEqual([2400, 2300, 2500, 2400]);
  });
});

describe("answeredLately", () => {
  it("stays quiet for two weeks after an answer", () => {
    expect(answeredLately(undefined, today)).toBe(false);
    expect(answeredLately({ date: "2026-12-17", used: null }, today)).toBe(true);
    expect(answeredLately({ date: "2026-12-16", used: 2275 }, today)).toBe(false);
  });
});
