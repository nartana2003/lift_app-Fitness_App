// What the Progress Food tab works out from the last days of logged meals. Pure: no Dexie, no React.
import type { MealRow, SupplementPeriod } from "../offline/db";
import { dayTotals, foodCount } from "./day";
import { nutrientsFor, type Totals } from "./maths";
import type { Targets } from "./targets";
import type { NutrientKey, Nutrients, VitaminOrMineral } from "./types";

/** What Progress shows in a list, each with its own detail. */
export type DetailNutrient = VitaminOrMineral | "fibre" | "sugar" | "sodium";

export type DayIntake = { date: string; foods: number; totals: Totals };

/** One entry per day, in the order given. A day with no food logged has `foods` 0. */
export function intakeByDay(
  days: readonly string[],
  meals: readonly MealRow[],
  supplementsOn: (date: string) => readonly Pick<SupplementPeriod, "nutrients">[],
): DayIntake[] {
  return days.map((date) => {
    const of = meals.filter((m) => m.date === date);
    return { date, foods: foodCount(of), totals: dayTotals(of, supplementsOn(date)) };
  });
}

/** The days an average is made from. Today is not over, so it counts only while it is all there is. */
export function countedDays(days: readonly DayIntake[], today: string): readonly DayIntake[] {
  const past = days.filter((d) => d.date !== today);
  return past.some((d) => d.foods > 0) ? past : days;
}

/** The average a day over the days with food logged and a value for `key`. Undefined when there are none. */
export function dailyAverage(days: readonly DayIntake[], key: NutrientKey): number | undefined {
  const values = days.filter((d) => d.foods > 0 && d.totals.total[key] !== undefined).map((d) => d.totals.total[key]!);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

/** A day counts as near the goal within this share of it, either side for calories. */
export const NEAR = 0.1;

/** Within 10% either side of the goal for calories, at least 90% of it for anything else. */
export const isNear = (key: NutrientKey, value: number, goal: number) => (key === "kcal" ? Math.abs(value - goal) <= goal * NEAR : value >= goal * (1 - NEAR));

/** Sugar's and sodium's figures are a most, not a target to reach. */
export const isLimit = (key: NutrientKey) => key === "sugar" || key === "sodium";

/**
 * How many of the days with food logged were near the goal: within 10% either side
 * for calories, at least 90% of it for protein.
 */
export function nearGoal(days: readonly DayIntake[], key: "kcal" | "protein", goal: number): { near: number; of: number } {
  const logged = days.filter((d) => d.foods > 0);
  const near = logged.filter((d) => isNear(key, d.totals.total[key] ?? 0, goal));
  return { near: near.length, of: logged.length };
}

/** A nutrient averaging under this share of its target is running low. */
export const LOW = 0.75;

/** With more than this share of the calories from foods that do not list a nutrient, a low average says nothing. */
export const UNLISTED = 0.1;

/**
 * `unlisted` counts the foods with no value for the nutrient; `unsure` is an average that they may
 * have made too low to go by. Without a target `fraction` is 0.
 */
export type NutrientAverage = { key: DetailNutrient; average: number; target?: number; fraction: number; unlisted: number; unsure: boolean };

/** The foods in the meals with no value for a nutrient, and their share of the calories. */
export function unlistedFoods(meals: readonly Pick<MealRow, "ingredients" | "serves">[], key: NutrientKey): { foods: number; share: number } {
  let foods = 0;
  let kcal = 0;
  let all = 0;
  for (const meal of meals) {
    for (const i of meal.ingredients) {
      const energy = (nutrientsFor(i.per100, i.grams).kcal ?? 0) * meal.serves;
      all += energy;
      if (Number.isFinite(i.per100[key])) continue;
      foods += 1;
      kcal += energy;
    }
  }
  return { foods, share: all > 0 ? kcal / all : 0 };
}

/** One nutrient's average against its target. Undefined when no food listed it. */
export function nutrientAverage(days: readonly DayIntake[], meals: readonly Pick<MealRow, "ingredients" | "serves">[], key: DetailNutrient, target?: number): NutrientAverage | undefined {
  const average = dailyAverage(days, key);
  if (average === undefined) return undefined;
  const { foods, share } = unlistedFoods(meals, key);
  // Reaching a target is certain whatever the other foods hold. Being under a limit is not.
  const reached = target !== undefined && !isLimit(key) && average / target >= LOW;
  const unsure = !reached && share > UNLISTED;
  // Shown as "at least": over every day with food, also those where nothing listed it.
  const shown = unsure ? days.reduce((sum, d) => sum + (d.foods > 0 ? (d.totals.total[key] ?? 0) : 0), 0) / days.filter((d) => d.foods > 0).length : average;
  return { key, average: shown, target, fraction: target ? shown / target : 0, unlisted: foods, unsure };
}

/** Each tracked nutrient with an average and a target, the furthest below its target first. */
export function nutrientAverages(days: readonly DayIntake[], meals: readonly Pick<MealRow, "ingredients" | "serves">[], tracked: readonly VitaminOrMineral[], targets: Targets): NutrientAverage[] {
  return tracked
    .flatMap((key) => nutrientAverage(days, meals, key, targets[key]) ?? [])
    .sort((a, b) => a.fraction - b.fraction);
}

/**
 * The share of a day's calories from each macro, adding up to 1. `other` is what they
 * do not explain (alcohol, or foods that do not list them), once it is over a tenth:
 * less is rounding on the labels. Undefined with no calories.
 */
export function macroShares(total: Nutrients): Record<"protein" | "carbs" | "fat" | "other", number> | undefined {
  const [protein, carbs, fat] = [(total.protein ?? 0) * 4, (total.carbs ?? 0) * 4, (total.fat ?? 0) * 9];
  const sum = protein + carbs + fat;
  const kcal = total.kcal ?? 0;
  if (kcal <= 0) return undefined;
  const other = Math.max(0, kcal - sum) / kcal;
  const whole = other > 0.1 ? kcal : sum;
  return { protein: protein / whole, carbs: carbs / whole, fat: fat / whole, other: other > 0.1 ? other : 0 };
}

/** The top of a bar chart, and round numbers up its side that keep clear of the goal line. */
export function chartScale(values: readonly number[], line = 0): { top: number; ticks: number[] } {
  const top = Math.max(line * 1.12, ...values.map((v) => v * 1.04)) || 1;
  const unit = 10 ** Math.floor(Math.log10(top / 4.5));
  const step = [1, 2, 5, 10].map((n) => n * unit).find((s) => top / s <= 4.5)!;
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
  return { top, ticks: ticks.filter((t) => t === 0 || !line || Math.abs(t - line) / top >= 0.13) };
}

/** The foods that gave the most of a nutrient over the meals, by the first part of their name. */
export function topSources(meals: readonly Pick<MealRow, "ingredients" | "serves">[], key: NutrientKey, limit = 3): string[] {
  const sums = new Map<string, number>();
  for (const meal of meals) {
    for (const i of meal.ingredients) {
      const per100 = i.per100[key];
      if (per100 === undefined || !(per100 > 0)) continue;
      const name = i.name.split(",")[0].trim();
      sums.set(name, (sums.get(name) ?? 0) + (per100 * i.grams * meal.serves) / 100);
    }
  }
  return [...sums].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name]) => name);
}

/** Foods that are high in each nutrient. */
export const HIGH_IN: Record<DetailNutrient, string> = {
  fibre: "Legumes, oats, wholegrain bread, berries, nuts",
  sugar: "Soft drink, lollies, dried fruit, juice, sauces",
  sodium: "Sauces, cured meat, cheese, bread, takeaway",
  iron: "Red meat, mussels, lentils, tofu, fortified cereal",
  b12: "Meat, fish, eggs, dairy, fortified soy milk",
  copper: "Oysters, nuts, seeds, dark chocolate, mushrooms",
  zinc: "Oysters, red meat, pumpkin seeds, chickpeas",
  calcium: "Milk, yoghurt, cheese, tofu set with calcium, sardines",
  magnesium: "Nuts, seeds, legumes, wholegrains, leafy greens",
  folate: "Leafy greens, legumes, asparagus, fortified bread",
  vitaminC: "Citrus, kiwi fruit, capsicum, broccoli, berries",
  iodine: "Fish, seaweed, dairy, iodised salt, eggs",
  selenium: "Brazil nuts, fish, eggs, meat, wholegrains",
  vitaminA: "Liver, carrot, sweet potato, spinach, eggs",
  potassium: "Potato, banana, legumes, spinach, yoghurt",
  omega3: "Salmon, sardines, mackerel, trout, tuna",
};
