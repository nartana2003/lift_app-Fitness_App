import { describe, expect, it } from "vitest";
import { foodReason, lowAdvice, lowText, lowTitle, type FoodReasonInput } from "../stall";

const days = (n: number, kcal: number | undefined, protein: number | undefined) =>
  Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, kcal, protein }));
const reason = (over: Partial<FoodReasonInput>) => foodReason({ days: days(20, 2000, 120), goals: { kcal: 2000, protein: 120 }, goalType: "build_muscle", ...over });

describe("foodReason", () => {
  it("low protein over enough full days", () => {
    expect(reason({ days: days(22, 2000, 70) })).toEqual({ status: "low", low: [{ key: "protein", goal: 120, average: 70 }], logged: 22 });
  });
  it("names both when both are low", () => {
    expect(reason({ days: days(14, 1400, 70) })).toMatchObject({ status: "low", low: [{ key: "kcal" }, { key: "protein" }] });
  });
  it("low is under 75% of the goal, not at it", () => {
    expect(reason({ days: days(14, 2000, 90) })).toBeNull();
    expect(reason({ days: days(14, 2000, 89) })).toMatchObject({ status: "low" });
  });
  it("needs 14 full days, and a day missing most meals is not one", () => {
    expect(reason({ days: days(13, 2000, 70) })).toEqual({ status: "few", logged: 13 });
    expect(reason({ days: [...days(13, 2000, 70), ...days(10, 600, 10)] })).toEqual({ status: "few", logged: 13 });
    // A day with little logged does not drag a good average down.
    expect(reason({ days: [...days(14, 2000, 120), ...days(10, 600, 10)] })).toEqual({ status: "fine" });
  });
  it("fine only when both are near their goals", () => {
    expect(reason({})).toEqual({ status: "fine" });
    expect(reason({ days: days(20, 1700, 120) })).toBeNull();
    expect(reason({ goals: { kcal: null, protein: 120 } })).toBeNull();
  });
  it("never says enough to someone losing fat, but still flags low protein", () => {
    expect(reason({ goalType: "fat_loss" })).toBeNull();
    expect(reason({ goalType: "fat_loss", days: days(20, 2000, 70) })).toMatchObject({ status: "low" });
  });
  it("does not judge protein on days where a food does not list it", () => {
    expect(reason({ days: [...days(10, 2000, 20), ...days(10, 2000, undefined)] })).toBeNull();
  });
  it("says nothing with no goals or no food", () => {
    expect(reason({ goals: { kcal: null, protein: null } })).toBeNull();
    expect(reason({ days: days(28, undefined, undefined) })).toBeNull();
  });
});

describe("wording", () => {
  const protein = { key: "protein", average: 70, goal: 120 } as const;
  const kcal = { key: "kcal", average: 1400, goal: 2000 } as const;
  it("one or both", () => {
    expect(lowTitle([protein])).toBe("Low protein might be why");
    expect(lowTitle([kcal, protein])).toBe("Low calories and protein might be why");
    expect(lowText([protein])).toBe("Low protein might be why. You averaged 70 g a day. Try eating closer to 120 g for 2 weeks before changing your workout.");
    expect(lowText([kcal, protein])).toContain("1,400 kcal and 70 g a day");
  });
  it("does not say to wait when the workout change stands", () => {
    expect(lowAdvice([protein], false)).toBe("Try eating closer to 120 g a day too.");
  });
});
