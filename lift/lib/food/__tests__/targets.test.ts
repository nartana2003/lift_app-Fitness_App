import { describe, expect, it } from "vitest";
import { ageOn, dailyTargets } from "../targets";
import { VITAMINS_AND_MINERALS } from "../types";

const TODAY = "2026-12-24";

describe("ageOn", () => {
  it("counts a birthday only once it has passed", () => {
    expect(ageOn("2000-12-24", TODAY)).toBe(26);
    expect(ageOn("2000-12-25", TODAY)).toBe(25);
  });

  it("is undefined without a usable birth date", () => {
    expect(ageOn("", TODAY)).toBeUndefined();
    expect(ageOn("2030-01-01", TODAY)).toBeUndefined();
  });
});

describe("dailyTargets", () => {
  it("gives every vitamin and mineral a target", () => {
    const t = dailyTargets("male", "2000-01-01", TODAY)!;
    expect(VITAMINS_AND_MINERALS.every((k) => t[k] > 0)).toBe(true);
  });

  it("differs by sex", () => {
    expect(dailyTargets("male", "2000-01-01", TODAY)).toMatchObject({ iron: 8, zinc: 14, magnesium: 400 });
    expect(dailyTargets("female", "2000-01-01", TODAY)).toMatchObject({ iron: 18, zinc: 8, magnesium: 310 });
  });

  it("changes with age", () => {
    expect(dailyTargets("female", "1970-01-01", TODAY)).toMatchObject({ iron: 8, calcium: 1300 });
    expect(dailyTargets("male", "1970-01-01", TODAY)).toMatchObject({ calcium: 1000, magnesium: 420 });
    expect(dailyTargets("male", "1950-01-01", TODAY)!.calcium).toBe(1300);
    expect(dailyTargets("female", "2010-01-01", TODAY)).toMatchObject({ iron: 15, calcium: 1300 });
  });

  it("is undefined when it would be a guess", () => {
    expect(dailyTargets("", "2000-01-01", TODAY)).toBeUndefined();
    expect(dailyTargets("prefer_not", "2000-01-01", TODAY)).toBeUndefined();
    expect(dailyTargets("other", "2000-01-01", TODAY)).toBeUndefined();
    expect(dailyTargets("male", "", TODAY)).toBeUndefined();
    expect(dailyTargets("male", "2020-01-01", TODAY)).toBeUndefined();
  });
});
