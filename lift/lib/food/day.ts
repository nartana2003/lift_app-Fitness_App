// What the Food screens work out from logged meals. Pure: no Dexie, no React.
import type { AiGuess, MealIngredient, MealRow, MealSource, SupplementPeriod, UserFoodRow } from "../offline/db";
import { dayKey } from "../planner";
import { dayTotal, gramsFor, mealTotal, nutrientsFor, type Totals } from "./maths";
import { NUTRIENTS, type Food, type NutrientKey } from "./types";

/** A meal being checked before it is logged, or a logged one being edited (with `id`). */
export type MealDraft = {
  id?: string;
  date: string;
  eaten_at: string;
  name: string;
  /** True once the name is the user's (or a logged meal's): it no longer follows the ingredients. */
  named: boolean;
  serves: number;
  source: MealSource;
  ingredients: MealIngredient[];
  /** The AI's answer a new meal started from. A logged meal keeps its own (saveMeal). */
  ai_guess?: AiGuess;
};

export const NUTRIENT_LABEL: Record<NutrientKey, string> = {
  kcal: "Calories",
  protein: "Protein",
  carbs: "Carbs",
  fat: "Fat",
  fibre: "Fibre",
  sugar: "Sugar",
  sodium: "Sodium",
  iron: "Iron",
  b12: "Vitamin B12",
  copper: "Copper",
  zinc: "Zinc",
  calcium: "Calcium",
  magnesium: "Magnesium",
  folate: "Folate",
  vitaminC: "Vitamin C",
  iodine: "Iodine",
  selenium: "Selenium",
  vitaminA: "Vitamin A",
  potassium: "Potassium",
  omega3: "Omega-3",
};

export const unitOf = (key: NutrientKey) => (NUTRIENTS[key] === "ug" ? "\u00b5g" : NUTRIENTS[key]);

/** A nutrient amount for the screen, without its unit. Undefined is "Not listed", never zero. */
export function fmtValue(key: NutrientKey, value: number | undefined): string {
  if (value === undefined) return "Not listed";
  const places = value >= 10 || ["kcal", "protein", "carbs", "fat"].includes(key) ? 0 : 1;
  const rounded = Number(value.toFixed(places));
  // A small amount that is there must not read as none.
  if (rounded === 0 && value > 0) return places === 0 ? "<1" : "<0.1";
  return rounded.toLocaleString("en-US");
}

/** "12 g", or "Not listed". */
export const fmtNutrient = (key: NutrientKey, value: number | undefined) =>
  value === undefined ? "Not listed" : `${fmtValue(key, value)} ${unitOf(key)}`;

export const round2 = (n: number) => Math.round(n * 100) / 100;

const PLURAL: Record<string, string> = { cup: "cups", piece: "pieces", bowl: "bowls", slice: "slices", serve: "serves" };

/** "150 g", "1.5 cups", "2 pieces". */
export function describeAmount({ amount, unit }: Pick<MealIngredient, "amount" | "unit">): string {
  const n = round2(amount);
  return `${n} ${n > 1 ? (PLURAL[unit] ?? unit) : unit}`;
}

export const mealTotals = (meal: Pick<MealRow, "ingredients" | "serves">): Totals =>
  mealTotal(
    meal.ingredients.map((i) => nutrientsFor(i.per100, i.grams)),
    meal.serves,
  );

/**
 * The day's meals plus the supplements that counted that day. A supplement adds to
 * the totals only: it is not a food, so it never counts as "not listed".
 */
export function dayTotals(meals: readonly MealRow[], supplements: readonly Pick<SupplementPeriod, "nutrients">[] = []): Totals {
  const out = dayTotal(meals.map(mealTotals));
  for (const s of supplements) {
    for (const [key, value] of Object.entries(s.nutrients) as [NutrientKey, number][]) out.total[key] = (out.total[key] ?? 0) + value;
  }
  return out;
}

export const foodCount = (meals: readonly Pick<MealRow, "ingredients">[]) => meals.reduce((n, m) => n + m.ingredients.length, 0);

/** The `count` days ending with `today` (YYYY-MM-DD), oldest first. */
export function lastDays(today: string, count = 7): string[] {
  const [y, m, d] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => dayKey(new Date(y, m - 1, d - (count - 1 - i))));
}

/** When a meal logged now counts as eaten on `date`: that day, at this time of day. */
export function eatenAt(date: string, now = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds()).toISOString();
}

/** "Oats, Banana and Whey": the first part of each database name. One food keeps its whole name. */
export function mealName(ingredients: readonly Pick<MealIngredient, "name">[]): string {
  if (ingredients.length === 1) return ingredients[0].name;
  const short = [...new Set(ingredients.map((i) => i.name.split(",")[0].trim()))];
  if (short.length < 2) return short[0] ?? "";
  return `${short.slice(0, -1).join(", ")} and ${short[short.length - 1]}`;
}

export const newDraft = (date: string, source: MealSource = "search", now = new Date()): MealDraft => ({
  date,
  eaten_at: eatenAt(date, now),
  name: "",
  named: false,
  serves: 1,
  source,
  ingredients: [],
});

export const draftOf = (meal: MealRow): MealDraft => ({
  id: meal.id,
  date: meal.date,
  eaten_at: meal.eaten_at,
  name: meal.name,
  named: true,
  serves: meal.serves,
  source: meal.source,
  ingredients: meal.ingredients,
});

/**
 * A logged meal as Edit meal opens it: the meal's serves are counted into each
 * ingredient, which is where they are now changed. A name made from the ingredients
 * keeps following them; any other is kept.
 */
export function editDraft(meal: MealRow): MealDraft {
  const by = meal.serves;
  const ingredients =
    by === 1 ? meal.ingredients : meal.ingredients.map((i) => ({ ...i, grams: i.grams * by, amount: i.amount * by, serves: (i.serves ?? 1) * by }));
  const named = meal.name !== mealName(meal.ingredients);
  return { ...draftOf(meal), serves: 1, ingredients, named };
}

/** A logged meal ready to be checked and logged again as a new one. */
export const repeatDraft = (meal: MealRow, date: string, now = new Date()): MealDraft => ({
  ...newDraft(date, meal.source, now),
  name: meal.name,
  named: true,
  serves: meal.serves,
  ingredients: meal.ingredients,
});

/** A copy of a logged meal for `date`: eaten now when that is today, else at the meal's own time of day. */
export const duplicateOf = ({ eaten_at, name, serves, source, ingredients }: MealRow, date: string, today: string, now = new Date()): Omit<MealDraft, "id" | "named"> => ({
  date,
  eaten_at: eatenAt(date, date === today ? now : new Date(eaten_at)),
  name,
  serves,
  source,
  ingredients,
});

export const withIngredients = (draft: MealDraft, ingredients: MealIngredient[]): MealDraft => ({
  ...draft,
  ingredients,
  name: draft.named ? draft.name : mealName(ingredients),
});

/** A food with values per 100 g: from the database, or one of the user's own. */
export type PickedFood = Pick<Food, "id" | "name" | "per100" | "units">;

export function ingredientOf(food: PickedFood, amount: number, unit: string): MealIngredient | undefined {
  const grams = gramsFor(food, amount, unit);
  if (grams === undefined) return undefined;
  return { food_id: food.id, name: food.name, grams, unit, amount, rough: false, per100: food.per100 };
}

/**
 * The units a logged ingredient can be edited in: the food's own, when it is still
 * known, with the weight it was logged at taking precedence.
 */
export function editableFood(ingredient: MealIngredient, known?: Pick<PickedFood, "units">): PickedFood {
  const { food_id: id, name, per100, unit, amount, grams } = ingredient;
  const units = { ...known?.units };
  if (unit !== "g" && unit !== "oz" && amount > 0) units[unit] = grams / amount;
  return { id, name, per100, units };
}

/** One serve of a saved food or dish, as ingredients. */
export function oneServe(food: Pick<UserFoodRow, "ingredients" | "serves">): MealIngredient[] {
  const serves = food.serves ?? 1;
  // An ingredient's own serves would no longer match a share of it.
  return (food.ingredients ?? []).map(({ serves: own, ...i }) => ({ ...i, grams: i.grams / serves, amount: i.amount / serves, ...(serves === 1 && own ? { serves: own } : {}) }));
}

/**
 * A typed number, or undefined when blank or not a number of zero or more. A comma
 * before exactly three digits groups thousands ("1,000"), else it is a decimal point ("2,5").
 */
export function typedNumber(text: string): number | undefined {
  const t = text.trim();
  const n = t ? Number(/^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(t) ? t.replace(/,/g, "") : t.replace(",", ".")) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * A food typed in by hand, from what one serve of `weight` grams holds. A value left
 * out stays "not listed". Undefined without a name, a weight or the calories, or when
 * a value given is not a number.
 */
export function manualFood(input: { name: string; weight: string; kcal: string; protein: string; carbs: string; fat: string }) {
  const name = input.name.trim();
  const weight = typedNumber(input.weight);
  if (!name || !weight || weight < 1 || weight > 10_000 || typedNumber(input.kcal) === undefined) return undefined;
  const per100: Food["per100"] = {};
  for (const key of ["kcal", "protein", "carbs", "fat"] as const) {
    if (!input[key].trim()) continue;
    const value = typedNumber(input[key]);
    if (value === undefined || value > 20_000) return undefined;
    per100[key] = (value * 100) / weight;
  }
  return { kind: "manual" as const, name, serves: null, ingredients: null, per100, units: { serve: weight } };
}

/** The saved food or dish that is this meal: the same name and one serve of the same foods. */
export function savedAs(foods: readonly UserFoodRow[], meal: Pick<MealDraft, "name" | "ingredients">): UserFoodRow | undefined {
  const name = meal.name.trim().toLowerCase();
  // By one serve of each, so a meal whose serves were counted into its foods still matches.
  const key = (list: readonly MealIngredient[]) => JSON.stringify(list.map((i) => [i.food_id, round2(i.grams / (i.serves ?? 1))]));
  return foods.find((f) => f.ingredients && f.name.toLowerCase() === name && key(oneServe(f)) === key(meal.ingredients));
}

/** Logged meals, latest first, one per name. */
export function recentMeals(meals: readonly MealRow[], limit = 10): MealRow[] {
  const seen = new Map<string, MealRow>();
  for (const m of [...meals].sort((a, b) => b.eaten_at.localeCompare(a.eaten_at))) {
    const key = m.name.toLowerCase();
    if (!seen.has(key)) seen.set(key, m);
  }
  return [...seen.values()].slice(0, limit);
}

/** The meal logged most often (at least twice), as last logged. */
export function usualMeal(meals: readonly MealRow[]): MealRow | undefined {
  const counts = new Map<string, number>();
  for (const m of meals) counts.set(m.name.toLowerCase(), (counts.get(m.name.toLowerCase()) ?? 0) + 1);
  let best: MealRow | undefined;
  let most = 1;
  // recentMeals is latest first, so a tie goes to the one eaten last.
  for (const m of recentMeals(meals, Infinity)) {
    const n = counts.get(m.name.toLowerCase())!;
    if (n > most) [best, most] = [m, n];
  }
  return best;
}
