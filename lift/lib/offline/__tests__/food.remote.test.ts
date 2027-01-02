import { describe, expect, it } from "vitest";
import { foodSettingsFromRemote, isMissingAiGuess, isPerExercise, MAX_INGREDIENTS, mealFromRemote, obsoleteDeadLetters, perKeyColumn, toRemoteRow, userFoodFromRemote } from "../remote";

// The food log's rows (migration 0013): what is accepted from the server, a backup
// or a screen, and what is sent.

const UID = "11111111-1111-4111-8111-111111111111";
const ID = "00000000-0000-4000-8000-000000000001";
const AT = "2026-12-24T02:00:00.000Z";
const tofu = { food_id: "afcd:F1", name: "Tofu", grams: 200, unit: "cup", amount: 1, rough: true, per100: { kcal: 120, iron: 2.66 } };
const meal = { id: ID, date: "2026-12-24", eaten_at: AT, name: "Lunch", serves: 1.5, source: "photo", photo_path: null, ingredients: [tofu], updated_at: AT, deleted_at: null };
const dish = { id: ID, kind: "dish", name: "Dal", serves: 4, ingredients: [tofu], per100: null, units: null, updated_at: AT, deleted_at: null };
const manual = { ...dish, kind: "manual", serves: null, ingredients: null, per100: { kcal: 50 }, units: { cup: 158 } };
const settings = {
  id: "food", activity: "very_active", kcal_goal: 2400, protein_goal: 150, tracked: ["iron", "b12"],
  supplements: [{ id: ID, name: "Iron", on: false, nutrients: { iron: 24 } }],
  supplement_log: [{ id: ID, name: "Iron", nutrients: { iron: 24 }, from: "2026-12-01", until: "2026-12-20" }], diet: "vegan", never_suggest: ["liver"], updated_at: AT,
};

describe("mealFromRemote", () => {
  it("keeps a good meal as it is, times in one format and unknown fields dropped", () => {
    expect(mealFromRemote(meal)).toEqual(meal);
    expect(mealFromRemote({ ...meal, user_id: UID, eaten_at: "2026-12-24T12:00:00+10:00", updated_at: "2026-12-24T02:00:00+00:00", deleted_at: "2026-12-24T02:00:00+00:00" })).toEqual({ ...meal, deleted_at: AT });
    expect(mealFromRemote({ ...meal, ingredients: [] })?.ingredients).toEqual([]);
  });

  it("keeps an ingredient's serves, and leaves out one serve or a value that is not usable", () => {
    const serves = (value: unknown) => mealFromRemote({ ...meal, ingredients: [{ ...tofu, serves: value }] })!.ingredients[0];
    expect(serves(2.5)).toEqual({ ...tofu, serves: 2.5 });
    for (const value of [1, 0, -2, 101, "2", null]) expect(serves(value)).toEqual(tofu);
  });

  it("a missing or unusable nutrient stays missing and a real zero stays zero", () => {
    const per100 = { kcal: 0, protein: null, iron: "2", zinc: -1, copper: NaN, b12: undefined, junk: 5 };
    expect(mealFromRemote({ ...meal, ingredients: [{ ...tofu, per100 }] })?.ingredients[0].per100).toEqual({ kcal: 0 });
  });

  it.each([
    ["id", "m1"], ["id", null], ["date", "soon"], ["date", "2026-02-31"], ["eaten_at", "never"], ["name", "  "], ["name", 5], ["serves", 0], ["serves", 101], ["serves", "1"],
    ["source", "voice"], ["updated_at", undefined], ["deleted_at", "x"], ["ingredients", null], ["ingredients", {}], ["ingredients", Array(MAX_INGREDIENTS + 1).fill(tofu)],
  ])("refuses a meal with %s %j", (field, value) => {
    expect(mealFromRemote({ ...meal, [field]: value })).toBeNull();
  });

  it.each([["food_id", ""], ["name", null], ["unit", ""], ["grams", -1], ["grams", Infinity], ["amount", "1"], ["per100", null], ["per100", [1]]])(
    "refuses the whole meal when an ingredient has %s %j, never dropping it quietly",
    (field, value) => {
      expect(mealFromRemote({ ...meal, ingredients: [tofu, { ...tofu, [field]: value }] })).toBeNull();
      expect(mealFromRemote({ ...meal, ingredients: [tofu, null] })).toBeNull();
    },
  );

  it("shortens long names by whole characters and drops what Postgres cannot store", () => {
    expect(mealFromRemote({ ...meal, name: "a\u0000b\ud83c " })?.name).toBe("a b");
    const long = mealFromRemote({ ...meal, name: "\u{20BB7}".repeat(300) })!.name;
    expect([...long]).toHaveLength(200);
    expect(long.isWellFormed()).toBe(true);
  });
});

describe("the AI's first guess", () => {
  const guess = { ingredients: [tofu], missing: [{ name: "Poi", grams: 80 }] };

  it("is kept and sent when the meal has one, and left out when it has none", () => {
    expect(mealFromRemote({ ...meal, ai_guess: { ...guess, junk: 1 } })).toEqual({ ...meal, ai_guess: guess });
    expect(toRemoteRow("meals", { ...meal, ai_guess: guess }, UID).ai_guess).toEqual(guess);
    // Left out of the upload too, so an edit by a device that has no guess never clears the stored one.
    for (const none of [null, undefined]) expect(toRemoteRow("meals", { ...meal, ai_guess: none }, UID)).not.toHaveProperty("ai_guess");
  });

  it.each([
    ["not an object", "x"], ["a list", [tofu]], ["without ingredients", { missing: [] }], ["without missing", { ingredients: [] }],
    ["with a bad ingredient", { ...guess, ingredients: [{ ...tofu, grams: -1 }] }], ["with a bad missing food", { ...guess, missing: [{ name: "", grams: 1 }] }],
    ["with a missing food that is no object", { ...guess, missing: [null] }], ["with too many foods", { ...guess, missing: Array(MAX_INGREDIENTS + 1).fill(guess.missing[0]) }],
  ])("%s is left out without refusing the meal", (_n, ai_guess) => {
    expect(mealFromRemote({ ...meal, ai_guess })).toEqual(meal);
  });

  it("only an unknown column counts as a server without it, not a refused value or another column", () => {
    const message = "Could not find the 'ai_guess' column of 'meals' in the schema cache";
    expect(isMissingAiGuess({ code: "PGRST204", message })).toBe(true);
    expect(isMissingAiGuess({ code: "42703", message: "column meals.ai_guess does not exist" })).toBe(true);
    expect(isMissingAiGuess({ code: "23514", message: 'violates check constraint "meals_ai_guess_check"' })).toBe(false);
    expect(isMissingAiGuess({ code: "PGRST204", message: "Could not find the 'name' column" })).toBe(false);
    expect(isMissingAiGuess(null)).toBe(false);
  });
});

describe("userFoodFromRemote", () => {
  it("keeps a dish, a manual food and a saved food", () => {
    expect(userFoodFromRemote(dish)).toEqual(dish);
    expect(userFoodFromRemote(manual)).toEqual(manual);
    expect(userFoodFromRemote({ ...dish, kind: "saved", serves: null })).toMatchObject({ kind: "saved", serves: null });
    expect(userFoodFromRemote({ ...manual, per100: {}, units: {} })).toMatchObject({ per100: {}, units: null });
  });

  it.each([
    ["both ingredients and values", { ...dish, per100: {} }],
    ["neither", { ...dish, ingredients: null }],
    ["a dish without serves", { ...dish, serves: null }],
    ["a dish without ingredients", { ...manual, kind: "dish", serves: 2 }],
    ["bad serves", { ...dish, serves: -1 }],
    ["a bad ingredient", { ...dish, ingredients: [{}] }],
    ["values that are not a map", { ...manual, per100: "x" }],
    ["units that are not a map", { ...manual, units: ["cup"] }],
    ["a unit of zero grams", { ...manual, units: { cup: 0 } }],
    ["an unknown kind", { ...manual, kind: "x" }],
    ["no change time", { ...manual, updated_at: null }],
  ])("refuses %s", (_n, row) => {
    expect(userFoodFromRemote(row)).toBeNull();
  });
});

describe("foodSettingsFromRemote", () => {
  it("keeps good settings, and only the 13 nutrients can be tracked", () => {
    expect(foodSettingsFromRemote(settings)).toEqual(settings);
    expect(foodSettingsFromRemote({ ...settings, tracked: ["b12", "kcal", "iron", "iron"], never_suggest: ["a", "a"] })).toMatchObject({ tracked: ["iron", "b12"], never_suggest: ["a"] });
    expect(foodSettingsFromRemote({ ...settings, activity: null, kcal_goal: null, protein_goal: undefined })).toMatchObject({ activity: null, kcal_goal: null, protein_goal: null });
    expect(foodSettingsFromRemote({ ...settings, supplements: [{ id: ID, name: "Iron", nutrients: {} }] })?.supplements[0].on).toBe(true);
  });

  it.each([
    ["activity", "extreme"], ["kcal_goal", 0], ["protein_goal", 1001], ["tracked", null], ["supplements", [{ name: "x" }]], ["supplements", ["x"]], ["supplement_log", {}], ["supplement_log", [null]], ["supplement_log", [{ id: ID, name: "x", nutrients: {}, from: "soon", until: null }]], ["supplement_log", [{ id: ID, name: "x", nutrients: {}, from: "2026-12-01", until: "x" }]], ["diet", null], ["never_suggest", [""]], ["updated_at", ""],
  ])("refuses %s %j", (field, value) => {
    expect(foodSettingsFromRemote({ ...settings, [field]: value })).toBeNull();
  });
});

describe("sending", () => {
  it("sends each row with the user's id, and the settings without their local key", () => {
    expect(toRemoteRow("meals", meal, UID)).toEqual({ ...meal, user_id: UID });
    expect(toRemoteRow("foods", dish, UID)).toEqual({ ...dish, user_id: UID });
    const { id: _id, ...rest } = settings;
    expect(toRemoteRow("food_settings", settings, UID)).toEqual({ ...rest, user_id: UID });
  });

  it("sends a photo path only from the user's own folder, within the server's 300 characters", () => {
    expect(toRemoteRow("meals", { ...meal, photo_path: `${UID}/a.jpg` }, UID).photo_path).toBe(`${UID}/a.jpg`);
    expect(toRemoteRow("meals", { ...meal, photo_path: `${UID}/${"a".repeat(263)}` }, UID).photo_path).toHaveLength(300);
    expect(toRemoteRow("meals", { ...meal, photo_path: `${UID}/${"a".repeat(264)}` }, UID).photo_path).toBeNull();
    expect(toRemoteRow("meals", { ...meal, photo_path: "someone-else/a.jpg" }, UID).photo_path).toBeNull();
  });

  it("a row that does not clean is sent as it is, so the server refuses it instead of storing half a meal", () => {
    expect(toRemoteRow("meals", { ...meal, serves: 0 }, UID)).toMatchObject({ serves: 0, ingredients: [tofu], user_id: UID });
    expect(toRemoteRow("foods", { ...dish, serves: 0 }, UID)).toMatchObject({ serves: 0, user_id: UID });
    expect(toRemoteRow("food_settings", { ...settings, diet: "x" }, UID)).toMatchObject({ diet: "x", user_id: UID });
  });

  it("the tables merge by change time and are keyed by id; a newer write replaces a rejected one", () => {
    for (const table of ["meals", "foods", "food_settings"] as const) {
      expect(isPerExercise(table)).toBe(true);
      expect(perKeyColumn(table)).toBe("id");
      const letter = { table, op: "upsert" as const, row: { id: ID } };
      expect(obsoleteDeadLetters([letter], [{ table, op: "upsert", row: { id: ID } }]).size).toBe(1);
      expect(obsoleteDeadLetters([letter], [{ table, op: "upsert", row: { id: "other" } }]).size).toBe(0);
    }
  });
});
