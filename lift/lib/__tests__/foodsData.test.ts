import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NUTRIENTS, type FoodFile } from "@/lib/food/types";

// The built public/foods.json (scripts/build-foods.mjs).

const file = JSON.parse(readFileSync(path.resolve(__dirname, "../../public/foods.json"), "utf8")) as FoodFile;
const named = (name: string) => file.foods.find((f) => f.name === name)!;

describe("foods.json", () => {
  it("has the Australian foods and the USDA gaps, each with its own id", () => {
    expect(file.foods.filter((f) => f.id.startsWith("afcd:"))).toHaveLength(1588);
    expect(file.foods.filter((f) => f.id.startsWith("usda:")).length).toBeGreaterThanOrEqual(20);
    expect(new Set(file.foods.map((f) => f.id)).size).toBe(file.foods.length);
  });

  it("has the whole dishes the Australian file lacks, one of each name", () => {
    for (const name of ["Soup, pho, with meat", "Biryani with chicken", "Falafel", "Tempeh", "Sushi roll, California", "Kimchi"]) expect(named(name), name).toBeDefined();
    expect(named("Falafel").id).toMatch(/^usda:/);
    expect(new Set(file.foods.map((f) => f.name.toLowerCase())).size).toBe(file.foods.length);
  });

  it("has the everyday foods the Australian file lacks, with the weight of one", () => {
    expect(file.foods.length).toBeGreaterThan(2500);
    // From a packet, not the 30 g bakery size.
    expect(named("Butter cookie, Danish style, from a packet").units).toEqual({ piece: 7.6 });
    expect(named("Cookie, chocolate chip").units).toEqual({ piece: 12.2 });
    expect(named("Doughnut, yeast type").units).toEqual({ piece: 60 });
    expect(named("Pie, apple").units).toMatchObject({ slice: 150 });
    expect(named("Big Mac (McDonalds)").units).toEqual({ piece: 205 });
    // A drink is measured in cups, not in a shop's "medium".
    expect(named("Coffee, Latte").units).toEqual({ cup: 240 });
    const kcal = named("Butter cookie, Danish style, from a packet").per100.kcal!;
    expect(kcal).toBeGreaterThan(400);
    expect(kcal).toBeLessThan(550);
  });

  it("holds only known nutrients and sensible numbers", () => {
    const bad = file.foods.filter(
      (f) =>
        !f.name ||
        Object.entries(f.per100).some(([k, v]) => !(k in NUTRIENTS) || !Number.isFinite(v) || v < 0) ||
        (f.per100.kcal ?? 0) > 950 ||
        Object.values(f.units ?? {}).some((grams) => !(grams > 0 && grams < 2000)),
    );
    expect(bad).toEqual([]);
  });

  it("converts energy to kilocalories and keeps the household weights", () => {
    const rice = named("Rice, white, boiled or rice cooker, no added salt");
    expect(rice.per100.kcal).toBeGreaterThan(100);
    expect(rice.per100.kcal).toBeLessThan(200);
    expect(rice.units).toEqual({ cup: 158 });
    expect(named("Roti or chapati").units).toEqual({ piece: 40 });
    expect(named("Dal").per100.iron).toBe(3.17);
  });

  it("leaves a nutrient USDA does not list as missing, not zero", () => {
    expect(named("Dal").per100).not.toHaveProperty("iodine");
  });

  it("carries the licence wording the source asks for", () => {
    const text = file.attribution.join(" ");
    expect(text).toContain("Food Standards Australia New Zealand");
    expect(text).toContain("Attribution-ShareAlike 3.0 Australia");
    expect(text).toContain("There are limitations associated with food composition databases.");
    expect(text).toContain("may not be appropriate for use in other countries");
  });
});
