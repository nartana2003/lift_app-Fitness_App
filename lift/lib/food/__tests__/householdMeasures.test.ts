import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gramsFor } from "../maths";
import type { FoodFile } from "../types";
import { addHouseholdMeasures } from "../../../scripts/household-measures.mjs";

const load = () => (JSON.parse(readFileSync("public/foods.json", "utf8")) as FoodFile).foods;
const foods = load();
const food = (name: string) => foods.find((f) => f.name === name)!;

describe("household measures in the food database", () => {
  it("turns common amounts into grams", () => {
    expect(gramsFor(food("Apple, pink lady, unpeeled, raw"), 1, "piece")).toBe(138);
    expect(gramsFor(food("Pasta, white wheat flour, boiled from dry, no added salt"), 2, "cup")).toBe(280);
    expect(gramsFor(food("Peanut butter, smooth & crunchy, no added sugar or salt"), 2, "tbsp")).toBe(32);
    expect(gramsFor(food("Bread, from wholemeal flour"), 2, "slice")).toBe(56);
    expect(gramsFor(food("Broccoli, fresh, boiled, drained"), 1, "cup")).toBe(156);
  });

  it("keeps the measures a food already had", () => {
    expect(food("Rice, white, boiled or rice cooker, no added salt").units).toEqual({ cup: 158 });
    expect(food("Banana, cavendish, peeled, raw").units).toEqual({ piece: 126 });
  });

  it("covers far more than the first 22 Australian foods, each with a believable weight", () => {
    const measured = foods.filter((f) => f.id.startsWith("afcd:") && f.units);
    expect(measured.length).toBeGreaterThan(180);
    const most: Record<string, number> = { cup: 350, piece: 250, slice: 80, tbsp: 25, tsp: 8 };
    for (const f of measured)
      for (const [unit, grams] of Object.entries(f.units!)) {
        expect(most[unit], `${f.name}: ${unit}`).toBeDefined();
        expect(grams, `${f.name}: ${unit}`).toBeGreaterThan(0);
        expect(grams, `${f.name}: ${unit}`).toBeLessThanOrEqual(most[unit]);
      }
  });

  it("has nothing left to add to the built file, so the file and the table agree", () => {
    expect(addHouseholdMeasures(load())).toBe(0);
  });

  it("stops when a line of the table fits no food", () => {
    expect(() => addHouseholdMeasures([{ id: "afcd:1", name: "Honey", per100: {} }])).toThrow(/no food fits/);
  });
});
