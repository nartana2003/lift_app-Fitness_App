import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanBarcode, labelProblem, lastGrams, productFromOff, startGrams } from "../barcode";
import type { MealIngredient } from "../../offline/db";
import type { FoodFile } from "../types";

describe("cleanBarcode", () => {
  it("accepts EAN-13, UPC-A and EAN-8 with a good check digit", () => {
    expect(cleanBarcode("4006381333931")).toBe("4006381333931");
    expect(cleanBarcode("036000291452")).toBe("036000291452");
    expect(cleanBarcode("96385074")).toBe("96385074");
  });

  it("drops spaces and dashes", () => {
    expect(cleanBarcode(" 4006 3813-33931 ")).toBe("4006381333931");
  });

  it("accepts a GTIN-14 whose check digit is right", () => {
    // 1 + 400638133393 and its check digit, worked out the same way.
    expect(cleanBarcode("14006381333938")).toBe("14006381333938");
    expect(cleanBarcode("14006381333939")).toBeUndefined();
  });

  it("rejects a wrong check digit, a wrong length and anything but digits", () => {
    expect(cleanBarcode("4006381333932")).toBeUndefined();
    expect(cleanBarcode("400638133393")).toBeUndefined();
    expect(cleanBarcode("40063813339a1")).toBeUndefined();
    expect(cleanBarcode("")).toBeUndefined();
    expect(cleanBarcode("123456789")).toBeUndefined();
  });
});

const bar = {
  status: 1,
  product: {
    product_name: " Muesli bar, oats and nuts ",
    brands: "Sample Co, Other",
    serving_quantity: "35",
    nutriments: { "energy-kcal_100g": 451, proteins_100g: 11.4, carbohydrates_100g: 54.3, fat_100g: 20, sodium_100g: 0.05, iron_100g: 0.0021, "vitamin-b12_100g": 0.0000004 },
  },
};

describe("productFromOff", () => {
  it("maps the label to values per 100 g in the units Lift stores", () => {
    const p = productFromOff(bar, "4006381333931")!;
    expect(p).toMatchObject({ id: "off:4006381333931", name: "Muesli bar, oats and nuts", brand: "Sample Co", serving: 35, listsVitamins: true });
    expect(p.per100.kcal).toBe(451);
    expect(p.per100.protein).toBeCloseTo(11.4);
    expect(p.per100.sodium).toBeCloseTo(50);
    expect(p.per100.iron).toBeCloseTo(2.1);
    expect(p.per100.b12).toBeCloseTo(0.4);
  });

  it("leaves out what the label does not list, and says when it lists no vitamins", () => {
    const p = productFromOff({ product: { product_name: "Crisps", nutriments: { "energy-kcal_100g": 520, fat_100g: 30 } } }, "96385074")!;
    expect(Object.keys(p.per100).sort()).toEqual(["fat", "kcal"]);
    expect(p.listsVitamins).toBe(false);
    expect(p.serving).toBeNull();
    expect(p.brand).toBe("");
  });

  it("works out calories from kilojoules when there is no kcal value", () => {
    const p = productFromOff({ product: { product_name: "Juice", nutriments: { energy_100g: 418.4 } } }, "96385074")!;
    expect(p.per100.kcal).toBeCloseTo(100);
  });

  it("keeps a zero that the label lists", () => {
    const p = productFromOff({ product: { product_name: "Water", nutriments: { "energy-kcal_100g": 0, sugars_100g: 0 } } }, "96385074")!;
    expect(p.per100).toEqual({ kcal: 0, sugar: 0 });
  });

  it("is undefined with no product, no name, no calories or malformed data", () => {
    expect(productFromOff(null, "96385074")).toBeUndefined();
    expect(productFromOff({ status: 0 }, "96385074")).toBeUndefined();
    expect(productFromOff({ product: { product_name: "", nutriments: { "energy-kcal_100g": 5 } } }, "96385074")).toBeUndefined();
    expect(productFromOff({ product: { product_name: "Mystery", nutriments: { proteins_100g: 3 } } }, "96385074")).toBeUndefined();
    expect(productFromOff({ product: { product_name: "Mystery", nutriments: "oops" } }, "96385074")).toBeUndefined();
  });

  it("ignores values that are not a number of zero or more, and a serving out of range", () => {
    const p = productFromOff({ product: { product_name: "Odd", serving_quantity: 0, nutriments: { "energy-kcal_100g": 100, proteins_100g: -1, fat_100g: "abc", fibre_100g: null } } }, "96385074")!;
    expect(p.per100).toEqual({ kcal: 100 });
    expect(p.serving).toBeNull();
    expect(productFromOff({ product: { product_name: "Odd", serving_quantity: 99999, nutriments: { "energy-kcal_100g": 1 } } }, "96385074")!.serving).toBeNull();
  });
});

describe("the serving of a product", () => {
  const serving = (serving_size: unknown, serving_quantity: unknown) =>
    productFromOff({ product: { product_name: "Cookies", serving_size, serving_quantity, nutriments: { "energy-kcal_100g": 502 } } }, "0077330345583")!.serving;

  it("is one piece when 100 g is given as a part number of pieces", () => {
    // As listed for Queen's Danish Butter Cookies, whose tin says 7.6 g (1 cookie).
    expect(serving("13.15 Cookies (100 g)", 100)).toBe(7.6);
    expect(serving("2,5 Kekse (100 g)", "100")).toBe(40);
  });

  it("is as listed for a whole number of pieces, a measure, plain grams or any other weight", () => {
    expect(serving("2 patties (100 g)", 100)).toBe(100);
    expect(serving("3.5 oz (100 g)", 100)).toBe(100);
    expect(serving("0.5 pack (100 g)", 100)).toBe(100);
    expect(serving("100.0g", 100)).toBe(100);
    expect(serving("100 g", 100)).toBe(100);
    expect(serving("1.5 bars (30 g)", 30)).toBe(30);
    expect(serving("4 cookies (30 g)", 30)).toBe(30);
    expect(serving(undefined, 35)).toBe(35);
    expect(serving(7, 100)).toBe(100);
    // Under 1 g a piece is not a serving.
    expect(serving("250.5 sprinkles (100 g)", 100)).toBe(100);
  });
});

describe("startGrams", () => {
  it("starts at one serving, else the amount logged last time, else 100 g", () => {
    expect(startGrams({ serving: 35 })).toBe(35);
    expect(startGrams({ serving: 35 }, 70)).toBe(35);
    expect(startGrams({ serving: null }, 7.6)).toBe(7.6);
    expect(startGrams({ serving: null })).toBe(100);
    // A serving of 100 g is often only what the values are given for.
    expect(startGrams({ serving: 100 }, 7.6)).toBe(7.6);
    expect(startGrams({ serving: 100 })).toBe(100);
  });
});

describe("lastGrams", () => {
  const ate = (food_id: string, grams: number, serves?: number) => {
    const ingredient: MealIngredient = { food_id, name: "Cookies", grams, unit: "g", amount: grams, rough: false, per100: {}, ...(serves ? { serves } : {}) };
    return { ingredients: [ingredient] };
  };

  it("is one serve of the newest meal with the food", () => {
    expect(lastGrams([ate("off:1", 100), ate("off:1", 7.6), ate("off:2", 40)], "off:1")).toBe(7.6);
    expect(lastGrams([ate("off:1", 22.8, 3)], "off:1")).toBe(7.6);
  });

  it("is undefined when the food was never logged", () => {
    expect(lastGrams([], "off:1")).toBeUndefined();
    expect(lastGrams([ate("off:2", 40)], "off:1")).toBeUndefined();
  });
});

describe("labelProblem", () => {
  it("flags numbers no food can have", () => {
    expect(labelProblem({ kcal: 2500, protein: 300 })).toMatch(/2,500 kcal per 100 g/);
    expect(labelProblem({ kcal: 400, protein: 60, carbs: 50, fat: 5 })).toMatch(/more than 100 g/);
    expect(labelProblem({ kcal: 400, sugar: 120 })).toMatch(/more than 100 g/);
    expect(labelProblem({ kcal: 100, fibre: 130 })).toMatch(/more than 100 g/);
    expect(labelProblem({ kcal: 10, sodium: 50_000 })).toMatch(/sodium/);
  });

  it("flags calories that cannot come from the macros", () => {
    expect(labelProblem({ kcal: 45, protein: 11.4, carbs: 54.3, fat: 20 })).toMatch(/far too low/);
    // 180 kJ of soft drink typed as kcal.
    expect(labelProblem({ kcal: 180, protein: 0, carbs: 10.8, fat: 0 })).toMatch(/kilojoules/);
  });

  it("lets real foods through: oil, salt, protein powder, wine, spirits, sugar-free sweets, water", () => {
    for (const food of [
      { kcal: 451, protein: 11.4, carbs: 54.3, fat: 20 },
      { kcal: 900, protein: 0, carbs: 0, fat: 100 },
      { kcal: 0, protein: 0, carbs: 0, fat: 0, sodium: 39_300 },
      { kcal: 380, protein: 90, carbs: 2, fat: 1 },
      { kcal: 83, protein: 0.1, carbs: 2.6, fat: 0 },
      { kcal: 231, protein: 0, carbs: 0, fat: 0 },
      { kcal: 240, protein: 0, carbs: 98, fat: 0 },
      { kcal: 0, protein: 0, carbs: 0, fat: 0 },
      { kcal: 400, sugar: 100 },
      {},
    ])
      expect(labelProblem(food)).toBeUndefined();
  });

  it("finds nothing wrong with the foods in Lift's own database, alcohol included", () => {
    const { foods } = JSON.parse(readFileSync("public/foods.json", "utf8")) as FoodFile;
    expect(foods.filter((f) => labelProblem(f.per100)).map((f) => f.name)).toEqual([]);
  });
});
