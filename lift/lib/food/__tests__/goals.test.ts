import { describe, expect, it } from "vitest";
import type { MealIngredient, UserFoodRow } from "../../offline/db";
import { describeAmount, manualFood, savedAs, typedNumber } from "../day";
import { activityFromWorkouts, dailyGoals, goalPercent, otherTargets, workedOut, type Body } from "../goals";

const TODAY = "2026-12-24";
const man: Body = { gender: "male", birth_date: "1996-01-01", weight: 70, height: 175 };

describe("worked-out targets", () => {
  it("uses Mifflin-St Jeor, the activity factor and the training goal", () => {
    // 700 + 1093.75 - 150 + 5 = 1648.75
    expect(workedOut(man, "light", "build_muscle", TODAY)).toEqual({ resting: 1649, protein: 112, kcal: 2490 });
    expect(workedOut(man, "sedentary", "general", TODAY).kcal).toBe(1980);
    expect(workedOut(man, "moderate", "strength", TODAY).kcal).toBe(2560);
    expect(workedOut(man, "very_active", "fat_loss", TODAY).kcal).toBe(2420);
    // The female constant is 166 lower.
    expect(workedOut({ ...man, gender: "female" }, "light", "general", TODAY).resting).toBe(1483);
  });

  it("changes calories by the training goal", () => {
    expect([goalPercent("build_muscle"), goalPercent("fat_loss"), goalPercent("strength"), goalPercent("general")]).toEqual([10, -15, 0, 0]);
  });

  it("gives protein but no calories when sex is other or not said, or the user is under 18", () => {
    for (const body of [{ ...man, gender: "other" as const }, { ...man, gender: "prefer_not" as const }, { ...man, gender: "" as const }, { ...man, birth_date: "2010-01-01" }]) {
      expect(workedOut(body, "light", "general", TODAY)).toEqual({ protein: 112 });
    }
  });

  it("works out nothing from missing or unbelievable measurements", () => {
    expect(workedOut({ ...man, weight: undefined }, "light", "general", TODAY)).toEqual({});
    expect(workedOut({ ...man, weight: 7 }, "light", "general", TODAY)).toEqual({});
    expect(workedOut({ ...man, height: 1.75 }, "light", "general", TODAY)).toEqual({ protein: 112 });
    expect(workedOut({ ...man, birth_date: "" }, "light", "general", TODAY)).toEqual({ protein: 112 });
  });

  it("gives resting energy but no calories before the activity is chosen", () => {
    expect(workedOut(man, null, "general", TODAY)).toEqual({ resting: 1649, protein: 112 });
  });

  it("prefers the user's own goals, and shows none before setup", () => {
    const none = { kcal_goal: null, protein_goal: null };
    expect(dailyGoals({ ...none, activity: null }, man, "general", TODAY)).toEqual({ kcal: null, protein: null });
    expect(dailyGoals({ ...none, activity: "light" }, man, "general", TODAY)).toEqual({ kcal: 2270, protein: 112 });
    expect(dailyGoals({ activity: "light", kcal_goal: 1800, protein_goal: 150 }, man, "general", TODAY)).toEqual({ kcal: 1800, protein: 150 });
    expect(dailyGoals({ activity: null, kcal_goal: 1800, protein_goal: null }, man, "general", TODAY)).toEqual({ kcal: 1800, protein: null });
  });
});

describe("typed values", () => {
  it("reads a comma before three digits as thousands", () => {
    expect([typedNumber("1,000"), typedNumber("12,500.5"), typedNumber("1,234,000"), typedNumber("0,125"), typedNumber("1,00")]).toEqual([1000, 12500.5, 1234000, 0.125, 1]);
  });

  it("reads a comma as a decimal point and refuses what is not zero or more", () => {
    expect([typedNumber("2,5"), typedNumber(" 0 "), typedNumber(""), typedNumber("-1"), typedNumber("abc")]).toEqual([2.5, 0, undefined, undefined, undefined]);
  });

  it("makes a food by hand per 100 g, leaving what was not typed out", () => {
    const made = manualFood({ name: " Roti ", weight: "40", kcal: "106", protein: "3", carbs: "", fat: "0" });
    expect(made).toEqual({ kind: "manual", name: "Roti", serves: null, ingredients: null, per100: { kcal: 265, protein: 7.5, fat: 0 }, units: { serve: 40 } });
    expect(describeAmount({ amount: 2, unit: "serve" })).toBe("2 serves");
  });

  it("refuses a food without a name, weight or calories, or with a value that is not a number", () => {
    const ok = { name: "Roti", weight: "40", kcal: "106", protein: "", carbs: "", fat: "" };
    for (const change of [{ name: " " }, { weight: "" }, { weight: "0.01" }, { kcal: "" }, { protein: "lots" }, { fat: "-2" }]) {
      expect(manualFood({ ...ok, ...change })).toBeUndefined();
    }
  });
});

describe("finding a meal in Saved foods", () => {
  const rice: MealIngredient = { food_id: "afcd:rice", name: "Rice", grams: 100, unit: "g", amount: 100, rough: false, per100: { kcal: 130 } };
  const dish: UserFoodRow = { id: "d", kind: "dish", name: "Fried rice", serves: 2, ingredients: [{ ...rice, grams: 200, amount: 200 }], per100: null, units: null, updated_at: TODAY, deleted_at: null };

  it("matches the name and one serve of the same foods", () => {
    expect(savedAs([dish], { name: "fried rice ", ingredients: [rice] })).toBe(dish);
    expect(savedAs([dish], { name: "Fried rice", ingredients: [{ ...rice, grams: 150 }] })).toBeUndefined();
    expect(savedAs([dish], { name: "Rice", ingredients: [rice] })).toBeUndefined();
    expect(savedAs([{ ...dish, ingredients: null }], { name: "Fried rice", ingredients: [rice] })).toBeUndefined();
  });
});

describe("activity level from logged workouts", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 864e5).toISOString();
  const every = (count: number) => Array.from({ length: count }, (_, i) => ago((i * 28) / count + 0.5));

  it("follows the weekly average over four weeks", () => {
    const old = ago(200);
    expect(activityFromWorkouts(every(2), old, now)).toEqual({ level: "sedentary", perWeek: 1 });
    expect(activityFromWorkouts(every(8), old, now)).toEqual({ level: "light", perWeek: 2 });
    expect(activityFromWorkouts(every(16), old, now)).toEqual({ level: "moderate", perWeek: 4 });
    expect(activityFromWorkouts(every(24), old, now)).toEqual({ level: "very_active", perWeek: 6 });
  });

  it("averages a new user over the weeks they have, and says nothing without recent workouts", () => {
    expect(activityFromWorkouts([ago(1), ago(3), ago(5), ago(6)], ago(6), now)).toEqual({ level: "moderate", perWeek: 4 });
    expect(activityFromWorkouts([], ago(200), now)).toBeUndefined();
    expect(activityFromWorkouts([ago(40)], ago(200), now)).toBeUndefined();
  });
});

describe("targets for what has no goal of its own", () => {
  it("splits the calories and takes fibre from the sex", () => {
    expect(otherTargets({ kcal: 2000, protein: 112 }, "male")).toEqual({ fat: 67, carbs: 237, fibre: 30, sugar: 90, sodium: 2000 });
    expect(otherTargets({ kcal: 2000, protein: 112 }, "female").fibre).toBe(25);
  });
  it("leaves out what it cannot work out", () => {
    expect(otherTargets({ kcal: null, protein: 112 }, "")).toEqual({ sugar: 90, sodium: 2000 });
    expect(otherTargets({ kcal: 2000, protein: null }, "")).toEqual({ fat: 67, sugar: 90, sodium: 2000 });
  });
  it("keeps the sugar limit the same whatever the calories: it is for total sugars, not 10% of calories", () => {
    expect(otherTargets({ kcal: 2000, protein: 112 }, "female")).toHaveProperty("sugar", 90);
    expect(otherTargets({ kcal: 3500, protein: 112 }, "male").sugar).toBe(90);
  });
  it("never goes below no carbs", () => {
    expect(otherTargets({ kcal: 1000, protein: 300 }, "female").carbs).toBe(0);
  });
});

describe("the least calories suggested", () => {
  const small = { birth_date: "1976-01-01", weight: 45, height: 150 };
  it("raises a worked-out goal that is too low, and says so", () => {
    // Was 1,000 a day.
    expect(workedOut({ ...small, gender: "female" }, "sedentary", "fat_loss", "2026-12-30")).toMatchObject({ kcal: 1200, raised: true });
    expect(workedOut({ ...small, gender: "male" }, "sedentary", "fat_loss", "2026-12-30")).toMatchObject({ kcal: 1500, raised: true });
    expect(dailyGoals({ kcal_goal: null, protein_goal: null, activity: "sedentary" }, { ...small, gender: "female" }, "fat_loss", "2026-12-30").kcal).toBe(1200);
  });
  it("leaves other goals and a typed goal alone", () => {
    const usual = workedOut({ gender: "male", birth_date: "1996-01-01", weight: 70, height: 175 }, "light", "fat_loss", "2026-12-30");
    expect(usual.kcal).toBeGreaterThan(1500);
    expect(usual.raised).toBeUndefined();
    expect(dailyGoals({ kcal_goal: 1000, protein_goal: null, activity: "sedentary" }, { ...small, gender: "female" }, "fat_loss", "2026-12-30").kcal).toBe(1000);
  });
});
