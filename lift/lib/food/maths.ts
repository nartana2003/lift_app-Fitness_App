import { NUTRIENTS, type Food, type NutrientKey, type Nutrients } from "./types";

export const GRAMS_PER_OZ = 28.349523125;

const KEYS = Object.keys(NUTRIENTS) as NutrientKey[];

export type Totals = {
  /** A nutrient that no item listed is absent, never zero. */
  total: Nutrients;
  /** Per nutrient, how many items had no value ("Not listed"). */
  notListed: Record<NutrientKey, number>;
};

/**
 * Grams in `amount` of `unit`: "g", "oz" or a key of `food.units`. Undefined
 * for a unit the food does not have or an amount that is not zero or more.
 */
export function gramsFor(food: Pick<Food, "units">, amount: number, unit: string): number | undefined {
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  if (unit === "g") return amount;
  if (unit === "oz") return amount * GRAMS_PER_OZ;
  const each = food.units && Object.hasOwn(food.units, unit) ? food.units[unit] : undefined;
  return each === undefined ? undefined : amount * each;
}

/** The nutrients in `grams` of a food. Nothing is rounded. */
export function nutrientsFor(per100: Nutrients, grams: number): Nutrients {
  const out: Nutrients = {};
  for (const key of KEYS) {
    const value = per100[key];
    // Not a truthiness or undefined check: a null from JSON would multiply to 0.
    if (Number.isFinite(value)) out[key] = (value! * grams) / 100;
  }
  return out;
}

function emptyTotals(): Totals {
  return { total: {}, notListed: Object.fromEntries(KEYS.map((k) => [k, 0])) as Totals["notListed"] };
}

/** The sum of logged items (each the result of `nutrientsFor`, or a stored copy of it). */
export function sumNutrients(items: readonly Nutrients[]): Totals {
  const out = emptyTotals();
  for (const item of items) {
    for (const key of KEYS) {
      const value = item[key];
      if (Number.isFinite(value)) out.total[key] = (out.total[key] ?? 0) + value!;
      else out.notListed[key] += 1;
    }
  }
  return out;
}

/** The items of one meal, times the number of serves. `notListed` counts foods, so serves do not change it. */
export function mealTotal(items: readonly Nutrients[], serves: number): Totals {
  const { total, notListed } = sumNutrients(items);
  for (const key of KEYS) {
    if (total[key] !== undefined) total[key] *= serves;
  }
  return { total, notListed };
}

/** The sum of a day's meals, keeping the count of foods with no value. */
export function dayTotal(meals: readonly Totals[]): Totals {
  const out = emptyTotals();
  for (const meal of meals) {
    for (const key of KEYS) {
      const value = meal.total[key];
      if (value !== undefined) out.total[key] = (out.total[key] ?? 0) + value;
      out.notListed[key] += meal.notListed[key];
    }
  }
  return out;
}
