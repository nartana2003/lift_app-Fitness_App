import { describe, expect, it } from "vitest";
import type { MealIngredient, MealRow } from "../../offline/db";
import { fixesOf, monthBefore, summariseFixes } from "../fixes";

const ing = (name: string, grams: number): MealIngredient => ({ food_id: `f:${name}`, name, grams, unit: "g", amount: grams, rough: true, per100: {} });
let n = 0;
const meal = (guess: MealIngredient[] | null, now: MealIngredient[], date = "2027-01-05"): MealRow => ({
  id: `m${++n}`,
  date,
  eaten_at: `${date}T0${n % 10}:00:00.000Z`,
  name: "Meal",
  serves: 1,
  source: "photo",
  photo_path: null,
  ingredients: now,
  ...(guess && { ai_guess: { ingredients: guess, missing: [] } }),
  updated_at: `${date}T00:00:00.000Z`,
  deleted_at: null,
});

describe("fixesOf", () => {
  it("finds nothing in an unchanged meal, a rounding difference or a meal with no guess", () => {
    expect(fixesOf(meal([ing("Dal", 200.4)], [ing("Dal", 200)]))).toEqual([]);
    expect(fixesOf(meal(null, [ing("Dal", 200)]))).toEqual([]);
  });

  it("tells a new amount, a swap, a missed food and a removed one apart", () => {
    expect(fixesOf(meal([ing("Rice", 150), ing("Naan", 90)], [ing("Rice", 220), ing("Roti", 45), ing("Ghee", 5)]))).toEqual([
      { kind: "amount", name: "Rice", by: 70 },
      { kind: "food", from: "Naan", to: "Roti" },
      { kind: "missed", name: "Ghee" },
    ]);
    expect(fixesOf(meal([ing("Dal", 200), ing("Naan", 90)], [ing("Dal", 200)]))).toEqual([{ kind: "food", from: "Naan", to: undefined }]);
  });
});

describe("summariseFixes", () => {
  it("counts one month's AI meals and puts the most repeated change first", () => {
    const meals = [
      meal([ing("Naan", 90)], [ing("Roti", 45)]),
      meal([ing("Naan", 90)], [ing("Roti", 45)]),
      meal([ing("Rice", 150)], [ing("Rice", 220), ing("Ghee", 5)]),
      meal([ing("Dal", 200)], [ing("Dal", 200), ing("Curd", 50)]),
      meal([ing("Dal", 200)], [ing("Dal", 200)]),
      meal(null, [ing("Banana", 100)]),
      meal([ing("Dal", 200)], [ing("Dal", 300)], "2026-12-30"),
      { ...meal([ing("Dal", 200)], [ing("Dal", 300)]), deleted_at: "2027-01-06T00:00:00.000Z" },
    ];
    const got = summariseFixes(meals, "2027-01");
    expect(got).toMatchObject({ meals: 5, fixed: 4, counts: { amount: 1, food: 2, missed: 2 } });
    expect(got.top).toHaveLength(3);
    expect(got.top[0]).toMatchObject({ title: "Roti", line: "AI said Naan", times: 2, mealId: meals[1].id });
    expect(summariseFixes(meals, "2026-12")).toMatchObject({ meals: 1, fixed: 1, top: [{ line: "AI guessed about 100 g too low" }] });
  });

  it("words a removed food and a high guess", () => {
    const got = summariseFixes([meal([ing("Rice", 250), ing("Naan", 90)], [ing("Rice", 200)])], "2027-01");
    expect(got.top.map((t) => t.line).sort()).toEqual(["AI added it, you removed it", "AI guessed about 50 g too high"]);
  });
});

it("steps back a month across the year", () => {
  expect(monthBefore("2027-01")).toBe("2026-12");
  expect(monthBefore("2027-11")).toBe("2027-10");
});
