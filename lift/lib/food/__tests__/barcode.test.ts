import { describe, expect, it } from "vitest";
import { cleanBarcode, productFromOff, startGrams } from "../barcode";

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

describe("startGrams", () => {
  it("starts at one serving, else 100 g", () => {
    expect(startGrams({ serving: 35 })).toBe(35);
    expect(startGrams({ serving: null })).toBe(100);
  });
});
