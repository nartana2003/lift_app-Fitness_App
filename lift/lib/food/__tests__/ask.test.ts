import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MealIngredient, UserFoodRow } from "@/lib/offline/db";
import { findFoods, MAX_ITEMS, MAX_TEXT, ingredientsFrom, MSG_BUSY, MSG_FAILED, MSG_NO_FOOD, MSG_NO_FOOD_PHOTO, MSG_OFFLINE, MSG_REFUSED, MSG_SIGN_IN, MSG_TOO_MANY, MSG_UNAVAILABLE } from "../ask";
import type { Food } from "../types";
import * as server from "@/lib/ai/log-food";

const foods: Food[] = [
  { id: "afcd:dal", name: "Dal", per100: { kcal: 100, iron: 2 } },
  { id: "afcd:rice", name: "Rice, white, boiled", per100: { kcal: 130 }, units: { cup: 158 } },
];
const loadFoods = vi.hoisted(() => vi.fn());
const freshFoods = vi.hoisted(() => vi.fn());
const userFoods = vi.hoisted(() => vi.fn());
vi.mock("../load", () => ({ loadFoods, freshFoods }));
vi.mock("../log", () => ({ userFoods }));
const net = { onLine: true };
vi.stubGlobal("navigator", net);
const fetched = vi.fn();
vi.stubGlobal("fetch", fetched);
afterAll(() => vi.unstubAllGlobals());

const item = (o: object = {}) => ({ name: "dal", food_id: "afcd:dal", item: null, grams: 200, rough: true, ...o });
const answer = (body: unknown, status = 200) => fetched.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
const rice: MealIngredient = { food_id: "afcd:rice", name: "Rice, white, boiled", grams: 237, unit: "cup", amount: 1.5, rough: true, per100: { kcal: 130 } };

beforeEach(() => {
  fetched.mockReset();
  loadFoods.mockReset().mockResolvedValue({ attribution: [], foods });
  freshFoods.mockReset().mockResolvedValue(null);
  userFoods.mockReset().mockResolvedValue([]);
  net.onLine = true;
});

it("keeps the same limits as the server", () => {
  expect([MAX_TEXT, MAX_ITEMS]).toEqual([server.MAX_TEXT, server.MAX_ITEMS]);
});

describe("ingredientsFrom", () => {
  it("takes every nutrient value from the database, whatever the answer says", () => {
    const { ingredients } = ingredientsFrom([item({ kcal: 9999, per100: { kcal: 9999 } })], foods, [], []);
    expect(ingredients).toEqual([{ food_id: "afcd:dal", name: "Dal", grams: 200, unit: "g", amount: 200, rough: true, per100: { kcal: 100, iron: 2 } }]);
  });

  it("names the foods that matched nothing", () => {
    const list = [item({ name: "poi", food_id: null }), item({ name: "soup", food_id: "afcd:gone" }), item({ name: "air", grams: 0 })];
    expect(ingredientsFrom(list, foods, [], [])).toEqual({ ingredients: [], missing: [{ name: "poi", grams: 200 }, { name: "soup", grams: 200 }, { name: "air", grams: 0 }] });
  });

  it("does not round a small amount to nothing", () => {
    expect([0.3, 0.004, 2.345, 157.6].map((grams) => ingredientsFrom([item({ grams })], foods, [], []).ingredients[0].grams)).toEqual([0.3, 0.004, 2.35, 158]);
  });

  it("uses a saved food or dish of that name, in proportion", () => {
    const dish = { id: "d", kind: "dish", name: "Tofu curry", serves: 2, per100: null, ingredients: [{ ...rice, grams: 316, amount: 2 }, { ...rice, name: "Tofu", grams: 84, unit: "g", amount: 84 }] } as unknown as UserFoodRow;
    // One serve is 200 g.
    const { ingredients } = ingredientsFrom([item({ name: "tofu curry", grams: 400, rough: false })], foods, [dish], []);
    expect(ingredients.map((i) => [i.name, i.grams, i.amount, i.unit, i.rough])).toEqual([["Rice, white, boiled", 316, 2, "cup", false], ["Tofu", 84, 84, "g", false]]);
    // The one the answer points at counts whatever it was called; an empty one never does.
    expect(ingredientsFrom([item({ name: "curry", own: 0 })], foods, [dish], [], [], [dish]).ingredients).toHaveLength(2);
    expect(ingredientsFrom([item()], foods, [{ ...dish, name: "Dal", ingredients: [] }], []).ingredients[0].food_id).toBe("afcd:dal");
  });

  it("a correction keeps, changes or drops a food that was not counted", () => {
    const poi = [{ name: "poi", grams: 100 }];
    expect(ingredientsFrom([item({ food_id: null, item: 1, grams: 150 })], foods, [], [rice], poi)).toEqual({ ingredients: [], missing: [{ name: "poi", grams: 150 }] });
    expect(ingredientsFrom([item()], foods, [], [rice], poi).missing).toEqual([]);
  });

  it("prefers a food the user added by hand under that name", () => {
    const own = [{ id: "mine", name: "Roti", per100: { kcal: 265 }, units: { serve: 40 } }, { id: "dish", name: "Dal", per100: null }] as unknown as UserFoodRow[];
    expect(ingredientsFrom([item({ name: "roti", food_id: null }), item()], foods, own, []).ingredients.map((i) => i.food_id)).toEqual(["mine", "afcd:dal"]);
  });

  it("keeps an ingredient that stays, in its own unit when the amount changes", () => {
    const kept = (grams: number, current = rice) => ingredientsFrom([item({ food_id: null, item: 0, grams, rough: false })], foods, [], [current]).ingredients[0];
    expect(kept(237.4)).toBe(rice);
    expect(kept(0.8, { ...rice, grams: 0.4, amount: 0.4, unit: "g" }).grams).toBe(0.8);
    expect(kept(316)).toMatchObject({ unit: "cup", amount: 2, grams: 316, rough: false, per100: rice.per100 });
    expect(kept(50, { ...rice, grams: 0, amount: 0 })).toMatchObject({ unit: "g", amount: 50, grams: 50 });
  });
});

describe("findFoods", () => {
  const sent = () => JSON.parse(fetched.mock.calls[0][1].body);

  it("sends the words, with the current ingredients only for a correction", async () => {
    answer({ items: [item()] });
    expect(await findFoods({ text: "dal" })).toMatchObject({ ok: true, missing: [], ingredients: [{ name: "Dal" }] });
    expect(sent()).toEqual({ text: "dal" });
    fetched.mockClear();
    answer({ items: [item({ food_id: null, item: 0, grams: 237 })] });
    expect(await findFoods({ text: "no dal" }, [rice])).toMatchObject({ ok: true, ingredients: [rice] });
    expect(sent()).toEqual({ text: "no dal", current: [{ name: rice.name, grams: 237 }] });
  });

  it("offers the user's own foods that the words may mean, with their serve", async () => {
    userFoods.mockResolvedValue([
      { id: "r", name: "Roti", per100: { kcal: 265 }, units: { serve: 40 } },
      { id: "c", name: "Tofu curry", serves: 2, per100: null, ingredients: [rice] },
      { id: "x", name: "Bread", per100: { kcal: 250 }, units: { serve: 30 } },
    ]);
    answer({ items: [item({ name: "flatbread", food_id: null, own: 0, grams: 80 })] });
    expect(await findFoods({ text: "two Roti and curry" })).toMatchObject({ ingredients: [{ food_id: "r", grams: 80 }] });
    expect(sent().own).toEqual([{ name: "Roti", grams: 40 }, { name: "Tofu curry", grams: 118.5 }]);
  });

  it("says why a correction cannot be sent", async () => {
    expect(await findFoods({ text: "x" }, Array.from({ length: MAX_ITEMS }, () => rice), undefined, [{ name: "poi", grams: 1 }])).toMatchObject({ message: MSG_TOO_MANY });
    expect(fetched).not.toHaveBeenCalled();
    answer({ error: "invalid_request" }, 400);
    expect(await findFoods({ text: "x" }, [{ ...rice, name: "<b>rice" }])).toMatchObject({ noFood: false, message: MSG_REFUSED });
  });

  it("fetches the database again for a food this device's copy lacks, and only then", async () => {
    const newer = { attribution: [], foods: [...foods, { id: "usda:cookie", name: "Cookie, butter or sugar", per100: { kcal: 480 } }] };
    const cookie = () => answer({ items: [item({ name: "butter cookies", food_id: "usda:cookie", grams: 60 })] });
    answer({ items: [item(), item({ name: "poi", food_id: null })] });
    await findFoods({ text: "dal and poi" });
    expect(freshFoods).not.toHaveBeenCalled();
    freshFoods.mockResolvedValueOnce(newer);
    cookie();
    expect(await findFoods({ text: "2 butter cookies" })).toMatchObject({ ok: true, missing: [], ingredients: [{ name: "Cookie, butter or sugar", grams: 60 }] });
    cookie();
    expect(await findFoods({ text: "2 butter cookies" })).toMatchObject({ noFood: true, message: expect.stringContaining("butter cookies") });
  });

  it("sends a photo as its type and data", async () => {
    answer({ items: [] });
    expect(await findFoods({ photo: "data:image/jpeg;base64,QUJD" })).toEqual({ ok: false, noFood: true, message: MSG_NO_FOOD_PHOTO });
    expect(sent()).toEqual({ photo: { media_type: "image/jpeg", data: "QUJD" } });
  });

  it("says when no food was found, or none that the database has", async () => {
    answer({ items: [] });
    expect(await findFoods({ text: "hello" })).toEqual({ ok: false, noFood: true, message: MSG_NO_FOOD });
    answer({ items: [item({ name: "poi", food_id: null })] });
    expect(await findFoods({ text: "poi" })).toMatchObject({ noFood: true, message: expect.stringContaining("poi") });
  });

  it("has a plain message for every failure", async () => {
    for (const [status, message] of [[503, MSG_UNAVAILABLE], [401, MSG_SIGN_IN], [429, MSG_BUSY], [502, MSG_FAILED], [422, MSG_FAILED]] as const) {
      answer({}, status);
      expect(await findFoods({ text: "dal" })).toEqual({ ok: false, noFood: false, message });
    }
    answer({ items: [{ name: 1 }] });
    expect(await findFoods({ text: "dal" })).toMatchObject({ message: MSG_FAILED });
    loadFoods.mockResolvedValueOnce(null);
    answer({ items: [item()] });
    expect(await findFoods({ text: "dal" })).toMatchObject({ message: MSG_FAILED });
    fetched.mockRejectedValueOnce(new TypeError("network"));
    expect(await findFoods({ text: "dal" })).toMatchObject({ message: MSG_FAILED });
    net.onLine = false;
    fetched.mockClear();
    expect(await findFoods({ text: "dal" })).toMatchObject({ message: MSG_OFFLINE });
    expect(fetched).not.toHaveBeenCalled();
  });
});
