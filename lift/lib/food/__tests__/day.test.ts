import { beforeEach, describe, expect, it } from "vitest";
import {
  dayTotals,
  duplicateOf,
  describeAmount,
  draftOf,
  eatenAt,
  editableFood,
  editDraft,
  fmtNutrient,
  fmtValue,
  foodCount,
  ingredientOf,
  lastDays,
  mealName,
  mealTotals,
  newDraft,
  oneServe,
  recentMeals,
  repeatDraft,
  savedAs,
  usualMeal,
  withIngredients,
} from "../day";
import { deleteMeal, mealsBetween, saveMeal } from "../log";
import { db, type MealIngredient, type MealRow } from "../../offline/db";

const ing = (name: string, per100: MealIngredient["per100"] = { kcal: 100 }, grams = 100): MealIngredient => ({
  food_id: `afcd:${name}`,
  name,
  grams,
  unit: "g",
  amount: grams,
  rough: false,
  per100,
});

const meal = (name: string, eaten_at: string, ingredients = [ing(name)], serves = 1): MealRow => ({
  id: `${name}-${eaten_at}`,
  date: eaten_at.slice(0, 10),
  eaten_at,
  name,
  serves,
  source: "search",
  photo_path: null,
  ingredients,
  updated_at: eaten_at,
  deleted_at: null,
});

describe("formatting", () => {
  it("says Not listed for a missing value and keeps a true zero", () => {
    expect(fmtNutrient("iron", undefined)).toBe("Not listed");
    expect(fmtNutrient("iron", 0)).toBe("0 mg");
  });
  it("rounds for the screen without showing a small amount as none", () => {
    expect(fmtValue("kcal", 1362.4)).toBe("1,362");
    expect(fmtValue("iron", 2.66)).toBe("2.7");
    expect(fmtValue("iron", 0.01)).toBe("<0.1");
    expect(fmtValue("protein", 0.2)).toBe("<1");
    expect(fmtNutrient("b12", 1.25)).toBe("1.3 \u00b5g");
  });
  it("describes amounts with plurals", () => {
    expect(describeAmount({ amount: 1.5, unit: "cup" })).toBe("1.5 cups");
    expect(describeAmount({ amount: 1, unit: "piece" })).toBe("1 piece");
    expect(describeAmount({ amount: 150, unit: "g" })).toBe("150 g");
    expect(describeAmount({ amount: 2, unit: "tbsp" })).toBe("2 tbsp");
  });
});

describe("totals", () => {
  it("multiplies a meal by its serves and counts foods with no value", () => {
    const t = mealTotals({ serves: 2, ingredients: [ing("a", { kcal: 100, iron: 1 }, 50), ing("b", { kcal: 200 })] });
    expect(t.total.kcal).toBe(500);
    expect(t.total.iron).toBe(1);
    expect(t.notListed.iron).toBe(1);
  });
  it("adds supplements without counting them as foods, and leaves unlisted nutrients absent", () => {
    const t = dayTotals([meal("a", "2026-12-24T01:00:00Z")], [{ nutrients: { iron: 5 } }, { nutrients: { iron: 1, b12: 50 } }]);
    expect(t.total.iron).toBe(6);
    expect(t.total.b12).toBe(50);
    expect(t.total.zinc).toBeUndefined();
    expect(t.notListed.iron).toBe(1);
    expect(t.notListed.zinc).toBe(1);
  });
  it("counts the foods of a day", () => {
    expect(foodCount([meal("a", "2026-12-24T01:00:00Z", [ing("a"), ing("b")]), meal("c", "2026-12-24T02:00:00Z")])).toBe(3);
  });
});

describe("dates", () => {
  it("lists the week ending today, across a month end", () => {
    expect(lastDays("2027-01-03")).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
  });
  it("puts a past day's meal on that day at the current time", () => {
    const at = new Date(eatenAt("2026-12-20", new Date(2026, 11, 24, 13, 5)));
    expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([20, 13, 5]);
  });
});

describe("drafts", () => {
  it("names a meal from its ingredients until the user names it", () => {
    expect(mealName([ing("Tofu, firm, raw")])).toBe("Tofu, firm, raw");
    expect(mealName([ing("Oats, rolled"), ing("Banana, raw"), ing("Whey, powder")])).toBe("Oats, Banana and Whey");
    expect(mealName([ing("Egg, boiled"), ing("Egg, fried")])).toBe("Egg");
    expect(mealName([])).toBe("");
    const d = withIngredients(newDraft("2026-12-24"), [ing("Banana, raw")]);
    expect(d.name).toBe("Banana, raw");
    expect(withIngredients({ ...d, name: "Snack", named: true }, [ing("x")]).name).toBe("Snack");
  });
  it("keeps the id when editing and drops it when logging again", () => {
    const m = meal("Lunch", "2026-12-20T02:00:00Z", [ing("a")], 2);
    expect(draftOf(m)).toMatchObject({ id: m.id, date: "2026-12-20", serves: 2, name: "Lunch" });
    const again = repeatDraft(m, "2026-12-24");
    expect(again.id).toBeUndefined();
    expect(again).toMatchObject({ date: "2026-12-24", serves: 2, name: "Lunch", named: true });
  });
  it("duplicates a meal as a new one: eaten now today, at its own time on another day", () => {
    const m = meal("Lunch", new Date("2026-12-20T12:45:00").toISOString(), [ing("a"), ing("b")], 2);
    const now = new Date("2026-12-24T18:20:00");
    const copy = duplicateOf(m, "2026-12-24", "2026-12-24", now);
    expect(copy).toEqual({ date: "2026-12-24", eaten_at: now.toISOString(), name: "Lunch", serves: 2, source: m.source, ingredients: m.ingredients });
    expect(duplicateOf(m, "2026-12-22", "2026-12-24", now)).toMatchObject({ date: "2026-12-22", eaten_at: new Date("2026-12-22T12:45:00").toISOString() });
  });
  it("opens a logged meal for editing with its serves counted into each food", () => {
    const m = meal("Lunch", "2026-12-20T02:00:00Z", [{ ...ing("a"), grams: 100, amount: 2 }, { ...ing("b"), grams: 40, amount: 40, serves: 2 }], 3);
    const d = editDraft(m);
    expect(d).toMatchObject({ id: m.id, serves: 1, name: "Lunch", named: true });
    expect(d.ingredients.map((i) => [i.grams, i.amount, i.serves])).toEqual([
      [300, 6, 3],
      [120, 120, 6],
    ]);
    expect(mealTotals(d)).toEqual(mealTotals(m));
    // Saved with more than one serve, a food drops its own serves; with one it keeps them.
    expect(oneServe({ ingredients: d.ingredients, serves: 2 })[0]).not.toHaveProperty("serves");
    expect(oneServe({ ingredients: d.ingredients, serves: 1 })[0].serves).toBe(3);
    const saved = { id: "s", kind: "saved", name: "Lunch", serves: 1, ingredients: m.ingredients.map((i) => ({ ...i, serves: undefined })) } as unknown as Parameters<typeof savedAs>[0][number];
    expect(savedAs([saved], { name: "Lunch", ingredients: editDraft({ ...m, ingredients: m.ingredients.map((i) => ({ ...i, serves: undefined })) }).ingredients })).toBeDefined();
    // One serve changes nothing, and a name made from the foods keeps following them.
    const one = meal("Banana, raw", "2026-12-20T02:00:00Z", [ing("Banana, raw")]);
    expect(editDraft(one).ingredients).toBe(one.ingredients);
    expect(editDraft(one).named).toBe(false);
  });
  it("makes an ingredient from a household unit and refuses an unknown unit", () => {
    const rice = { id: "afcd:r", name: "Rice", per100: { kcal: 130 }, units: { cup: 158 } };
    expect(ingredientOf(rice, 1.5, "cup")).toMatchObject({ grams: 237, unit: "cup", amount: 1.5, food_id: "afcd:r" });
    expect(ingredientOf(rice, 1, "slice")).toBeUndefined();
  });
  it("edits a logged ingredient in the weight it was logged at", () => {
    const logged = { ...ing("Rice"), unit: "cup", amount: 2, grams: 300 };
    expect(editableFood(logged, { units: { cup: 158, bowl: 200 } }).units).toEqual({ cup: 150, bowl: 200 });
    expect(editableFood(logged).units).toEqual({ cup: 150 });
    expect(editableFood(ing("Rice")).units).toEqual({});
  });
  it("takes one serve of a dish", () => {
    const [one] = oneServe({ serves: 4, ingredients: [ing("lentils", {}, 400)] });
    expect([one.grams, one.amount]).toEqual([100, 100]);
    expect(oneServe({ serves: null, ingredients: null })).toEqual([]);
  });
});

describe("recent and usual meals", () => {
  const meals = [
    meal("Oats", "2026-12-20T22:00:00Z"),
    meal("Oats", "2026-12-21T22:00:00Z"),
    meal("Dal", "2026-12-22T08:00:00Z"),
    meal("dal", "2026-12-23T08:00:00Z"),
    meal("Cake", "2026-12-23T09:00:00Z"),
  ];
  it("lists each name once, latest first", () => {
    expect(recentMeals(meals).map((m) => m.name)).toEqual(["Cake", "dal", "Oats"]);
    expect(recentMeals(meals, 1)).toHaveLength(1);
  });
  it("picks the most frequent, the later one on a tie, and none before a repeat", () => {
    expect(usualMeal(meals)?.name).toBe("dal");
    expect(usualMeal([...meals, meal("Oats", "2026-12-19T22:00:00Z")])?.name).toBe("Oats");
    expect(usualMeal([meals[4]])).toBeUndefined();
    expect(usualMeal([])).toBeUndefined();
  });
});

describe("mealsBetween", () => {
  beforeEach(() => Promise.all(db.tables.map((t) => t.clear())));

  it("returns both end days in eating order and leaves out deleted meals", async () => {
    const save = (date: string, name: string) => saveMeal({ date, eaten_at: `${date}T02:00:00Z`, name, serves: 1, source: "search", ingredients: [ing(name)] });
    await save("2026-12-24", "c");
    await save("2026-12-22", "a");
    await save("2026-12-21", "too old");
    const gone = await save("2026-12-23", "deleted");
    await save("2026-12-23", "b");
    await deleteMeal(gone.id);
    expect((await mealsBetween("2026-12-22", "2026-12-24")).map((m) => m.name)).toEqual(["a", "b", "c"]);
  });
});
