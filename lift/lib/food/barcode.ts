// Barcodes: checking a scanned or typed code, and turning an Open Food Facts product into
// a food with values per 100 g. Pure: no Dexie, no React, no network.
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
  const serving = num(p.serving_quantity);
  const brand = typeof p.brands === "string" ? p.brands.split(",")[0].trim().slice(0, 100) : "";
  return {
    id: `off:${code}`,
    name,
    brand,
    per100,
    serving: serving && serving >= 1 && serving <= 5000 ? serving : null,
    listsVitamins: MICRO.some((k) => per100[k] !== undefined),
  };
}

/** The amount a product starts at, in grams: one serving when the label has one, else 100 g. */
export const startGrams = (product: Pick<Product, "serving">) => product.serving ?? 100;
