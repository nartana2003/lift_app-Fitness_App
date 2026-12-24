import { describe, expect, it } from "vitest";
import { dayTotal, gramsFor, mealTotal, nutrientsFor, sumNutrients } from "../maths";
import type { Nutrients } from "../types";

const tofu: Nutrients = { kcal: 144, iron: 2.66 };

describe("gramsFor", () => {
  const rice = { units: { cup: 158 } };

  it("takes grams, ounces and the food's own measures", () => {
    expect(gramsFor(rice, 200, "g")).toBe(200);
    expect(gramsFor(rice, 2, "oz")).toBeCloseTo(56.699, 3);
    expect(gramsFor(rice, 1.5, "cup")).toBe(237);
    expect(gramsFor({}, 0, "g")).toBe(0);
  });

  it("is undefined for a unit the food does not have", () => {
    expect(gramsFor(rice, 1, "slice")).toBeUndefined();
    expect(gramsFor(rice, 1, "constructor")).toBeUndefined();
    expect(gramsFor({}, 1, "cup")).toBeUndefined();
  });

  it("is undefined for an amount that is not zero or more", () => {
    expect(gramsFor(rice, -1, "g")).toBeUndefined();
    expect(gramsFor(rice, Number.NaN, "cup")).toBeUndefined();
    expect(gramsFor(rice, Infinity, "oz")).toBeUndefined();
  });
});

describe("nutrientsFor", () => {
  it("scales the per 100 g values (the plan's tofu example)", () => {
    expect(nutrientsFor(tofu, 200).iron).toBe(5.32);
    expect(nutrientsFor(tofu, 500).iron).toBe(13.3);
  });

  it("keeps a missing value missing and a listed zero zero", () => {
    expect(nutrientsFor({ b12: 0 }, 200)).toStrictEqual({ b12: 0 });
    expect(nutrientsFor({ iron: null } as unknown as Nutrients, 200)).toStrictEqual({});
  });
});

describe("totals", () => {
  it("sums what is listed and counts what is not", () => {
    const { total, notListed } = sumNutrients([tofu, { kcal: 100 }, { b12: 0 }]);
    expect(total).toStrictEqual({ kcal: 244, iron: 2.66, b12: 0 });
    expect(notListed.kcal).toBe(1);
    expect(notListed.iron).toBe(2);
    expect(notListed.b12).toBe(2);
    expect(notListed.zinc).toBe(3);
  });

  it("is empty, not zero, with no items", () => {
    const { total, notListed } = sumNutrients([]);
    expect(total).toStrictEqual({});
    expect(notListed.iron).toBe(0);
  });

  it("multiplies a meal by its serves but not its count of foods", () => {
    const { total, notListed } = mealTotal([tofu, { kcal: 100 }], 2);
    expect(total).toStrictEqual({ kcal: 488, iron: 5.32 });
    expect(notListed.iron).toBe(1);
    expect(notListed.zinc).toBe(2);
    expect(mealTotal([tofu], 0.5).total.kcal).toBe(72);
  });

  it("adds up a day from its meals", () => {
    const day = dayTotal([mealTotal([tofu], 1), mealTotal([{ kcal: 100 }, { zinc: 1 }], 1)]);
    expect(day.total).toStrictEqual({ kcal: 244, iron: 2.66, zinc: 1 });
    expect(day.notListed.kcal).toBe(1);
    expect(day.notListed.iron).toBe(2);
    expect(day.notListed.copper).toBe(3);
    expect(dayTotal([]).total).toStrictEqual({});
  });
});
