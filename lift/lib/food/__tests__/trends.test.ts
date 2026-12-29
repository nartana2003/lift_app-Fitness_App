import { describe, expect, it } from "vitest";
import type { MealIngredient, MealRow } from "../../offline/db";
import { dailyTargets } from "../targets";
import { dailyAverage, HIGH_IN, intakeByDay, LOW, nearGoal, nutrientAverages, topSources, unlistedFoods } from "../trends";
import { VITAMINS_AND_MINERALS } from "../types";

const ing = (name: string, grams: number, per100: MealIngredient["per100"]): MealIngredient => ({
  food_id: `afcd:${name}`,
  name,
  grams,
  unit: "g",
  amount: grams,
  rough: false,
  per100,
});
const meal = (date: string, ingredients: MealIngredient[], serves = 1): MealRow => ({
  id: `${date}-${ingredients[0].name}`,
  date,
  eaten_at: `${date}T12:00:00.000Z`,
  name: ingredients[0].name,
  serves,
  source: "search",
  photo_path: null,
  ingredients,
  updated_at: `${date}T12:00:00.000Z`,
  deleted_at: null,
});

const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
const none = () => [];
const tofu = (grams: number) => ing("Tofu, firm", grams, { kcal: 144, protein: 15, iron: 2.66 });
const rice = (grams: number) => ing("Rice, white", grams, { kcal: 130, protein: 2.7 });

describe("intakeByDay", () => {
  it("gives one entry a day, with no food on a day with no meal", () => {
    const out = intakeByDay(days, [meal(days[0], [tofu(100)])], none);
    expect(out.map((d) => d.foods)).toEqual([1, 0, 0]);
    expect(out[0].totals.total.kcal).toBe(144);
    expect(out[1].totals.total.kcal).toBeUndefined();
  });

  it("adds the supplements of the day to the totals", () => {
    const out = intakeByDay([days[0]], [meal(days[0], [tofu(100)])], () => [{ nutrients: { iron: 5 } }]);
    expect(out[0].totals.total.iron).toBeCloseTo(7.66);
  });

  it("multiplies a meal by its serves", () => {
    const out = intakeByDay([days[0]], [meal(days[0], [tofu(100)], 2)], none);
    expect(out[0].totals.total.kcal).toBe(288);
  });
});

describe("dailyAverage", () => {
  it("averages over the days with food, not all days", () => {
    const out = intakeByDay(days, [meal(days[0], [tofu(100)]), meal(days[2], [tofu(200)])], none);
    expect(dailyAverage(out, "kcal")).toBe(216);
  });

  it("is undefined with no food logged or no value listed", () => {
    expect(dailyAverage(intakeByDay(days, [], none), "kcal")).toBeUndefined();
    expect(dailyAverage(intakeByDay(days, [meal(days[0], [rice(100)])], none), "iron")).toBeUndefined();
  });

  it("ignores a day with only a supplement", () => {
    const out = intakeByDay(days, [meal(days[0], [tofu(100)])], () => [{ nutrients: { iron: 5 } }]);
    expect(dailyAverage(out, "iron")).toBeCloseTo(7.66);
  });
});

describe("nearGoal", () => {
  const out = intakeByDay(days, [meal(days[0], [tofu(1000)]), meal(days[1], [tofu(500)]), meal(days[2], [tofu(100)])], none);
  // 1440, 720 and 144 kcal; 150, 75 and 15 g protein.

  it("counts calorie days within 10% either side of the goal", () => {
    expect(nearGoal(out, "kcal", 1500)).toEqual({ near: 1, of: 3 });
    expect(nearGoal(out, "kcal", 1000)).toEqual({ near: 0, of: 3 });
  });

  it("counts protein days at 90% of the goal or more, however far over", () => {
    expect(nearGoal(out, "protein", 100)).toEqual({ near: 1, of: 3 });
    expect(nearGoal(out, "protein", 70)).toEqual({ near: 2, of: 3 });
  });

  it("leaves a day with no food out of both counts", () => {
    expect(nearGoal(intakeByDay(days, [], none), "kcal", 2000)).toEqual({ near: 0, of: 0 });
  });
});

describe("nutrientAverages", () => {
  const targets = dailyTargets("male", "1996-01-01", "2026-12-03")!;

  it("lists the lowest against target first and skips what has no value", () => {
    const meals = [meal(days[0], [ing("Tofu, firm", 100, { iron: 2.66, zinc: 4 })])];
    const out = intakeByDay(days, meals, none);
    const list = nutrientAverages(out, meals, ["iron", "zinc", "copper"], targets);
    expect(list.map((n) => n.key)).toEqual(["zinc", "iron"]);
    expect(list[0].fraction).toBeCloseTo(4 / 14);
    expect(list[0].target).toBe(14);
    expect(list[0].fraction).toBeLessThan(LOW);
  });

  it("keeps only the tracked ones", () => {
    const meals = [meal(days[0], [ing("Tofu, firm", 100, { iron: 2.66, zinc: 4 })])];
    const out = intakeByDay(days, meals, none);
    expect(nutrientAverages(out, meals, ["zinc"], targets).map((n) => n.key)).toEqual(["zinc"]);
  });
});

describe("a nutrient some foods do not list", () => {
  const targets = dailyTargets("male", "1996-01-01", "2026-12-03")!;
  const iron = (meals: MealRow[]) => nutrientAverages(intakeByDay(days, meals, none), meals, ["iron"], targets)[0];
  const bar = (grams: number) => ing("Bar", grams, { kcal: 144 });

  it("is unsure, not low, when those foods gave over 10% of the calories", () => {
    expect(iron([meal(days[0], [tofu(100), bar(100)])])).toMatchObject({ unlisted: 1, unsure: true });
    expect(iron([meal(days[0], [tofu(100), bar(5)])])).toMatchObject({ unlisted: 1, unsure: false });
    expect(iron([meal(days[0], [tofu(100)])])).toMatchObject({ unlisted: 0, unsure: false });
  });

  it("gives a true minimum: a day where nothing listed it counts as a day", () => {
    expect(iron([meal(days[0], [tofu(100)]), meal(days[1], [bar(100)])]).average).toBeCloseTo(1.33);
  });

  it("is never unsure once the listed foods reach the target", () => {
    expect(iron([meal(days[0], [tofu(400), bar(400)])]).unsure).toBe(false);
  });

  it("counts serves in the share, and copes with no calories", () => {
    expect(unlistedFoods([meal(days[0], [tofu(100)]), meal(days[1], [bar(100)], 3)], "iron")).toEqual({ foods: 1, share: 0.75 });
    expect(unlistedFoods([meal(days[0], [ing("Water", 100, { kcal: 0 })])], "iron")).toEqual({ foods: 1, share: 0 });
  });
});

describe("topSources", () => {
  it("ranks foods by how much of the nutrient they gave, using the first part of the name", () => {
    const meals = [meal(days[0], [tofu(100), rice(300), ing("Spinach, raw", 100, { iron: 2.7 })]), meal(days[1], [ing("Tofu, silken", 100, { iron: 0.01 })])];
    expect(topSources(meals, "iron")).toEqual(["Spinach", "Tofu"]);
  });

  it("counts serves, skips a food without the nutrient and honours the limit", () => {
    const meals = [meal(days[0], [tofu(100), ing("Spinach, raw", 100, { iron: 2.7 })], 1), meal(days[1], [ing("Lentils", 100, { iron: 3.3 })], 3)];
    expect(topSources(meals, "iron", 1)).toEqual(["Lentils"]);
    expect(topSources(meals, "b12")).toEqual([]);
  });
});

describe("HIGH_IN", () => {
  it("has a list for every vitamin and mineral", () => {
    expect(Object.keys(HIGH_IN).sort()).toEqual([...VITAMINS_AND_MINERALS].sort());
  });
});
