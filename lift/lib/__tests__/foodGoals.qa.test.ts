// QA for calorie tracker step 2b: targets, typed numbers and supplement days.
import { beforeEach, describe, expect, it } from "vitest";
import { manualFood, mealName, oneServe, savedAs } from "../food/day";
import { dailyGoals, workedOut, type Body } from "../food/goals";
import { deleteUserFood, foodSettings, saveFoodSettings, saveUserFood, supplementsOn, userFoods } from "../food/log";
import { db, type MealIngredient, type Supplement } from "../offline/db";

const TODAY = "2026-12-24";
const man: Body = { gender: "male", birth_date: "1996-01-01", weight: 70, height: 175 };
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour);
const d = (day: number) => `2026-12-${String(day).padStart(2, "0")}`;
const iron = (mg: number, on = true): Supplement => ({ id: "11111111-1111-4111-8111-111111111111", name: "Iron", on, nutrients: { iron: mg } });
const dose = async (day: number) => supplementsOn(await foodSettings(), d(day)).map((p) => p.nutrients.iron);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("ages and measurements", () => {
  it("starts working calories out on the 18th birthday, not the day before", () => {
    expect(workedOut({ ...man, birth_date: "2008-12-24" }, "light", "general", TODAY).kcal).toBeGreaterThan(0);
    expect(workedOut({ ...man, birth_date: "2008-12-25" }, "light", "general", TODAY)).toEqual({ protein: 112 });
  });

  it("gives no calories for a birth date in the future", () => {
    expect(workedOut({ ...man, birth_date: "2030-01-01" }, "light", "general", TODAY)).toEqual({ protein: 112 });
  });

  it("never gives a negative calorie goal for a mistyped birth year", () => {
    const goals = dailyGoals({ activity: "light", kcal_goal: null, protein_goal: null }, { ...man, birth_date: "1096-01-01" }, "general", TODAY);
    expect(goals.kcal === null || goals.kcal > 0).toBe(true);
  });
});

describe("numbers typed with a thousands comma", () => {
  it("does not turn 1,200 calories into 1.2", () => {
    const food = manualFood({ name: "Feast", weight: "500", kcal: "1,200", protein: "", carbs: "", fat: "" });
    // Refusing it or reading 1200 are both fine; saving 1.2 kcal is not.
    if (food) expect((food.per100.kcal! * 500) / 100).toBeCloseTo(1200);
  });

  it("does not turn a 1,000 g serve into 1 g", () => {
    const food = manualFood({ name: "Pot", weight: "1,000", kcal: "900", protein: "", carbs: "", fat: "" });
    if (food) expect(food.units.serve).toBe(1000);
  });
});

describe("supplement doses across days", () => {
  it("keeps each day's own dose through changes, off and on again", async () => {
    await saveFoodSettings({ supplements: [iron(5)] }, at(1));
    await saveFoodSettings({ supplements: [iron(10)] }, at(5));
    await saveFoodSettings({ supplements: [iron(10, false)] }, at(8));
    await saveFoodSettings({ supplements: [iron(10)] }, at(10));
    expect(await dose(1)).toEqual([5]);
    expect(await dose(4)).toEqual([5]);
    expect(await dose(5)).toEqual([10]);
    expect(await dose(7)).toEqual([10]);
    expect(await dose(8)).toEqual([]);
    expect(await dose(9)).toEqual([]);
    expect(await dose(10)).toEqual([10]);
  });

  it("counts only the last of several changes made on one day, just before midnight included", async () => {
    await saveFoodSettings({ supplements: [iron(5)] }, at(1));
    await saveFoodSettings({ supplements: [iron(7)] }, at(3, 0));
    await saveFoodSettings({ supplements: [iron(9)] }, at(3, 23));
    expect(await dose(2)).toEqual([5]);
    expect(await dose(3)).toEqual([9]);
    expect((await foodSettings()).supplement_log).toHaveLength(2);
  });

  it("leaves past days alone when a supplement is removed", async () => {
    await saveFoodSettings({ supplements: [iron(5)] }, at(1));
    await saveFoodSettings({ supplements: [] }, at(4));
    expect(await dose(3)).toEqual([5]);
    expect(await dose(4)).toEqual([]);
  });

  it("is not restarted by saving the goal", async () => {
    await saveFoodSettings({ supplements: [iron(5)] }, at(1));
    const before = (await foodSettings()).supplement_log;
    await saveFoodSettings({ activity: "light", kcal_goal: null, protein_goal: 120 }, at(9));
    expect((await foodSettings()).supplement_log).toEqual(before);
    expect((await foodSettings()).supplements).toEqual([iron(5)]);
  });
});

describe("saved dishes", () => {
  const rice: MealIngredient = { food_id: "afcd:rice", name: "Rice", grams: 100, unit: "g", amount: 100, rough: false, per100: { kcal: 130 } };

  it("finds a logged serve of a dish with an uneven number of serves and a trailing space in its name", async () => {
    await saveUserFood({ kind: "dish", name: "Stew ", serves: 3, ingredients: [rice], per100: null, units: null });
    const [dish] = await userFoods();
    expect(savedAs([dish], { name: dish.name, ingredients: oneServe(dish) })).toBe(dish);
    expect(savedAs([dish], { name: "stew ", ingredients: oneServe(dish) })).toBe(dish);
  });

  it("refuses zero serves and too many, storing nothing", async () => {
    for (const serves of [0, -1, 101]) {
      await expect(saveUserFood({ kind: "dish", name: "Bad", serves, ingredients: [rice], per100: null, units: null })).rejects.toThrow();
    }
    expect(await userFoods()).toHaveLength(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("drops a removed dish from the list", async () => {
    const dish = await saveUserFood({ kind: "dish", name: mealName([rice]), serves: 1, ingredients: [rice], per100: null, units: null });
    await deleteUserFood(dish.id);
    expect(await userFoods()).toEqual([]);
  });
});
