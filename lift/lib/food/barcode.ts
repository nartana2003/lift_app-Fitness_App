// Barcodes: checking a scanned or typed code, and turning an Open Food Facts product into
// a food with values per 100 g. Pure: no Dexie, no React, no network.
import type { MealRow } from "../offline/db";
import type { Food, NutrientKey, Nutrients } from "./types";

/** A food found by its barcode. `id` is "off:<code>". `serving` is the grams in one serving, when the label says. */
export type Product = Pick<Food, "id" | "name" | "per100"> & { brand: string; serving: number | null; listsVitamins: boolean };

/** The digits of a code typed or scanned: spaces and dashes dropped. Undefined unless it is a valid EAN-8, UPC-A, EAN-13 or GTIN-14. */
export function cleanBarcode(text: string): string | undefined {
  const code = text.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return undefined;
  // The last digit checks the others: weights 3 and 1 from the right, starting with 3 for the digit before it.
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check ? code : undefined;
}

/** Open Food Facts gives grams per 100 g. Each nutrient with the factor to the unit it is stored in. */
const FROM_GRAMS: readonly [NutrientKey, string, number][] = [
  ["protein", "proteins", 1],
  ["carbs", "carbohydrates", 1],
  ["fat", "fat", 1],
  ["fibre", "fiber", 1],
  ["sugar", "sugars", 1],
  ["sodium", "sodium", 1000],
  ["iron", "iron", 1000],
  ["zinc", "zinc", 1000],
  ["copper", "copper", 1000],
  ["calcium", "calcium", 1000],
  ["magnesium", "magnesium", 1000],
  ["potassium", "potassium", 1000],
  ["vitaminC", "vitamin-c", 1000],
  ["b12", "vitamin-b12", 1e6],
  ["folate", "vitamin-b9", 1e6],
  ["iodine", "iodine", 1e6],
  ["selenium", "selenium", 1e6],
  ["vitaminA", "vitamin-a", 1e6],
];

const MICRO: readonly NutrientKey[] = ["iron", "b12", "copper", "zinc", "calcium", "magnesium", "folate", "vitaminC", "iodine", "selenium", "vitaminA", "potassium"];

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Measures that are not pieces: "3.5 oz (100 g)" does not say what one of the food weighs. */
const MEASURES = /^(cups?|oz|onz|ounces?|fl|tbsps?|tsps?|tablespoons?|teaspoons?|g|gr|grams?|ml|cl|dl|l|lbs?)$/i;

/**
 * Grams in one serving. Some entries fill in 100 g and how many pieces that is, such as
 * "13.15 Cookies (100 g)". No label has a serving of 13.15 cookies, so one piece is the serving.
 */
function servingGrams(size: unknown, quantity: unknown): number | null {
  const grams = num(quantity);
  if (!grams || grams < 1 || grams > 5000) return null;
  const [, count, word] = (typeof size === "string" && size.trim().match(/^(\d+[.,]\d+)\s*(\p{L}+)/u)) || [];
  const pieces = count ? Number(count.replace(",", ".")) : 1;
  if (grams !== 100 || pieces <= 1 || Number.isInteger(pieces) || MEASURES.test(word)) return grams;
  const one = Math.round((grams / pieces) * 10) / 10;
  return one >= 1 ? one : grams;
}

/**
 * The product from an Open Food Facts answer, or undefined when there is none or it lists
 * no calories. A value the label does not list stays absent, never zero.
 */
export function productFromOff(json: unknown, code: string): Product | undefined {
  const root = json as { status?: unknown; product?: Record<string, unknown> } | null;
  const p = root?.product;
  if (!p || typeof p !== "object") return undefined;
  const n = (p.nutriments && typeof p.nutriments === "object" ? p.nutriments : {}) as Record<string, unknown>;
  const kj = num(n["energy_100g"]);
  const kcal = num(n["energy-kcal_100g"]) ?? (kj === undefined ? undefined : kj / 4.184);
  const name = typeof p.product_name === "string" ? p.product_name.trim().slice(0, 200) : "";
  if (kcal === undefined || !name) return undefined;
  const per100: Nutrients = { kcal };
  for (const [key, off, factor] of FROM_GRAMS) {
    const v = num(n[`${off}_100g`]);
    if (v !== undefined) per100[key] = v * factor;
  }
  const brand = typeof p.brands === "string" ? p.brands.split(",")[0].trim().slice(0, 100) : "";
  return {
    id: `off:${code}`,
    name,
    brand,
    per100,
    serving: servingGrams(p.serving_size, p.serving_quantity),
    listsVitamins: MICRO.some((k) => per100[k] !== undefined),
  };
}

/** Whether the database lists a real serving. 100 g is often only what the values are given for. */
export const hasServing = ({ serving }: Pick<Product, "serving">) => serving !== null && serving !== 100;

/** The amount a product starts at, in grams: one serving when the database lists one, else what was logged last time, else 100 g. */
export const startGrams = (product: Pick<Product, "serving">, last?: number) => (hasServing(product) ? product.serving! : (last ?? 100));

/** Grams in one serve of a food the last time it was logged. `meals` are oldest first. */
export function lastGrams(meals: readonly Pick<MealRow, "ingredients">[], foodId: string): number | undefined {
  for (let i = meals.length - 1; i >= 0; i--) {
    const found = meals[i].ingredients.find((ing) => ing.food_id === foodId);
    if (found) return Math.round((found.grams / (found.serves ?? 1)) * 10) / 10;
  }
  return undefined;
}

/** The most a food can hold per 100 g: pure fat is about 900 kcal, pure salt about 39,000 mg of sodium. Rounding on the label is allowed for. */
const MOST_KCAL = 910;
const MOST_SODIUM = 40_000;
const MOST_GRAMS = 105;

/**
 * Why the numbers of a product cannot be right, or undefined when nothing looks wrong. The
 * database is typed in by volunteers. Only clear mistakes count: calories above the macros
 * can be alcohol and below them can be sweeteners, so a small mismatch is let through.
 */
export function labelProblem({ kcal, protein, carbs, fat, sugar, fibre, sodium }: Nutrients): string | undefined {
  if (kcal !== undefined && kcal > MOST_KCAL) return `It says ${Math.round(kcal).toLocaleString("en-GB")} kcal per 100 g, but no food has more than about 900.`;
  const grams = [protein, carbs, fat].reduce<number>((sum, v) => sum + (v ?? 0), 0);
  if (grams > MOST_GRAMS || (sugar ?? 0) > MOST_GRAMS || (fibre ?? 0) > MOST_GRAMS) return "It lists more than 100 g of nutrients in 100 g of food.";
  if (sodium !== undefined && sodium > MOST_SODIUM) return "It lists more sodium than pure salt has.";
  if (kcal === undefined || protein === undefined || carbs === undefined || fat === undefined) return undefined;
  const fromMacros = 4 * protein + 4 * carbs + 9 * fat;
  if (fromMacros - kcal > 100 && fromMacros > 2 * kcal) return "Its calories are far too low for its protein, carbs and fat.";
  // 1 kcal is 4.184 kJ, and kilojoules typed as calories are a common mistake.
  const ratio = kcal / fromMacros;
  if (kcal - fromMacros > 50 && ratio > 3.7 && ratio < 4.7) return "Its calories look like kilojoules.";
  return undefined;
}
