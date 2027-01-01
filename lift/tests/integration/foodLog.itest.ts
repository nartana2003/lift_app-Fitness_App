import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// The food log (migration 0013): owner-only access, the later change wins in the
// database, a delete is a kept row, the shape and size checks, account deletion,
// and the real sync code uploading and pulling between two devices.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, flush, FOOD_SETTINGS_LOADED_KEY, pendingCount, pullFood } = await import("@/lib/offline/sync");
const { DEFAULT_FOOD_SETTINGS, deleteMeal, foodSettings, mealsOn, saveFoodSettings, saveMeal, saveUserFood, userFoods } = await import("@/lib/food/log");
const { NUTRIENTS } = await import("@/lib/food/types");

let alice: TestUser;
let bob: TestUser;
let carol: TestUser | undefined;

const NOON = "2026-12-24T02:00:00.000Z";
const ONE = "2026-12-24T03:00:00.000Z";
const tofu = { food_id: "afcd:F1", name: "Tofu", grams: 200, unit: "g", amount: 200, rough: false, per100: { kcal: 120, iron: 2.66 } };
const meal = (o: Record<string, unknown> = {}) => ({ id: randomUUID(), date: "2026-12-24", eaten_at: NOON, name: "Lunch", serves: 1, source: "search", ingredients: [tofu], updated_at: NOON, ...o });
const food = (o: Record<string, unknown> = {}) => ({ id: randomUUID(), kind: "dish", name: "Dal", serves: 4, ingredients: [tofu], updated_at: NOON, ...o });
const settings = (o: Record<string, unknown> = {}) => ({ tracked: ["iron"], updated_at: NOON, ...o });
const rows: Record<string, () => Record<string, unknown>> = { meals: meal, foods: food, food_settings: settings };
const TABLES = ["meals", "foods", "food_settings"] as const;

async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
}
const stored = async (id: string) => (await admin.from("meals").select("name, deleted_at").eq("user_id", alice.id).eq("id", id)).data?.[0];

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  holder.client = alice.client;
});

beforeEach(async () => {
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: FOOD_SETTINGS_LOADED_KEY, value: true });
  for (const t of TABLES) await admin.from(t).delete().in("user_id", [alice.id, bob.id]);
});

afterAll(async () => {
  await deleteUser(alice);
  await deleteUser(bob);
  await deleteUser(carol);
  vi.unstubAllGlobals();
});

describe.each(TABLES)("row-level security on %s", (table) => {
  it("only the owner can read, change, delete or write their rows", async () => {
    expect((await alice.client.from(table).insert(rows[table]())).error).toBeNull();
    const own = async () => (await admin.from(table).select("*").eq("user_id", alice.id)).data;
    const before = await own();
    expect(before).toHaveLength(1);
    expect((await alice.client.from(table).select("user_id")).data).toEqual([{ user_id: alice.id }]);

    expect((await bob.client.from(table).select("user_id")).data).toEqual([]);
    await bob.client.from(table).update({ updated_at: "2027-01-01T00:00:00Z" }).eq("user_id", alice.id);
    await bob.client.from(table).delete().eq("user_id", alice.id);
    expect(await own()).toEqual(before);
    expect((await bob.client.from(table).insert({ ...rows[table](), user_id: alice.id })).error?.code).toBe("42501");
    expect((await anonClient().from(table).select("user_id")).data ?? []).toEqual([]);
  });

  it("an older or same-time upsert is ignored and a newer one applies", async () => {
    const row = { ...rows[table](), user_id: alice.id };
    const field = table === "food_settings" ? "diet" : "name";
    const up = async (value: string, updated_at: string) => {
      expect((await alice.client.from(table).upsert({ ...row, [field]: value, updated_at })).error).toBeNull();
      return ((await admin.from(table).select("*").eq("user_id", alice.id)).data as Record<string, unknown>[])[0][field];
    };
    expect(await up("vegan", NOON)).toBe("vegan");
    expect(await up("vegetarian", "2026-12-24T01:00:00Z")).toBe("vegan");
    expect(await up("vegetarian", NOON)).toBe("vegan");
    expect(await up("vegetarian", ONE)).toBe("vegetarian");
  });
});

describe("the database rules", () => {
  it("the same id in two accounts is two rows (a backup restored into another account)", async () => {
    const m = meal();
    expect((await alice.client.from("meals").upsert({ ...m, user_id: alice.id })).error).toBeNull();
    expect((await bob.client.from("meals").upsert({ ...m, user_id: bob.id })).error).toBeNull();
    expect((await admin.from("meals").select("user_id").eq("id", m.id)).data).toHaveLength(2);
  });

  it.each([
    ["no serves", { serves: 0 }],
    ["an unknown source", { source: "voice" }],
    ["an empty name", { name: "" }],
    ["ingredients that are not a list", { ingredients: { a: 1 } }],
    ["too many ingredients", { ingredients: Array(101).fill(tofu) }],
    ["too much data", { ingredients: [{ ...tofu, name: "x".repeat(300_000) }] }],
    ["an AI guess that is not an object", { ai_guess: [tofu] }],
    ["an AI guess with too much data", { ai_guess: { ingredients: [], missing: [{ name: "x".repeat(500_000), grams: 1 }] } }],
    ["a photo in another user's folder", { photo_path: `${randomUUID()}/a.jpg` }],
  ])("refuses a meal with %s", async (_n, o) => {
    expect((await alice.client.from("meals").insert(meal(o))).error?.code).toBe("23514");
  });

  it("accepts a photo path in the user's own folder", async () => {
    expect((await alice.client.from("meals").insert(meal({ photo_path: `${alice.id}/a.jpg` }))).error).toBeNull();
  });

  it.each([
    ["both ingredients and values", { per100: {} }],
    ["neither", { ingredients: null }],
    ["a dish without serves", { serves: null }],
    ["values that are not a map", { kind: "manual", ingredients: null, per100: [1] }],
    ["units that are not a map", { units: "cup" }],
  ])("refuses a food with %s", async (_n, o) => {
    expect((await alice.client.from("foods").insert(food(o))).error?.code).toBe("23514");
  });

  it.each([
    ["an unknown nutrient", { tracked: ["vitaminD"] }],
    ["an unknown diet", { diet: "keto" }],
    ["a goal below zero", { kcal_goal: -1 }],
    ["supplements that are not a list", { supplements: {} }],
    ["a supplement log that is not a list", { supplement_log: {} }],
    ["too long a never suggest list", { never_suggest: Array.from({ length: 101 }, (_, i) => `f${i}`) }],
  ])("refuses settings with %s", async (_n, o) => {
    expect((await alice.client.from("food_settings").insert(settings(o))).error?.code).toBe("23514");
  });

  it("deleting the account removes its food log", async () => {
    carol = await createUser();
    for (const t of TABLES) expect((await carol.client.from(t).insert(rows[t]())).error).toBeNull();
    await deleteUser(carol);
    for (const t of TABLES) expect((await admin.from(t).select("user_id").eq("user_id", carol.id)).data).toEqual([]);
    carol = undefined;
  });
});

describe("sync with a real database", () => {
  it("a meal, a food and the settings reach a second device exactly, a missing nutrient still missing", async () => {
    const m = await saveMeal({ date: "2026-12-24", eaten_at: NOON, name: "Lunch", serves: 1.5, source: "text", ingredients: [{ ...tofu, grams: 0.1 + 0.2 }] });
    const f = await saveUserFood({ kind: "manual", name: "Bar", serves: null, ingredients: null, per100: { kcal: 0 }, units: { piece: 40 } });
    const s = await saveFoodSettings({ activity: "light", never_suggest: ["liver", 'a "b", {c}'], supplements: [{ id: randomUUID(), name: "Iron", on: false, nutrients: { iron: 24 } }] });
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);

    await Promise.all(db.tables.map((t) => t.clear()));
    await pullFood();
    expect(await mealsOn("2026-12-24")).toEqual([m]);
    expect(await userFoods()).toEqual([f]);
    expect(await foodSettings()).toEqual(s);
  });

  it("the AI's first guess reaches a second device, and an older client's edit keeps it", async () => {
    const ai_guess = { ingredients: [{ ...tofu, grams: 150 }], missing: [{ name: "Poi", grams: 80 }] };
    const m = await saveMeal({ date: "2026-12-24", eaten_at: NOON, name: "Lunch", serves: 1, source: "photo", ingredients: [tofu], ai_guess });
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    await Promise.all(db.tables.map((t) => t.clear()));
    await pullFood();
    expect(await mealsOn("2026-12-24")).toEqual([m]);
    // An older client sends every column but this one.
    const { ai_guess: _none, ...older } = m;
    expect((await alice.client.from("meals").upsert({ ...older, name: "Edited", updated_at: "2099-01-01T00:00:00Z", user_id: alice.id })).error).toBeNull();
    expect((await admin.from("meals").select("name, ai_guess").eq("id", m.id)).data).toEqual([{ name: "Edited", ai_guess }]);
  });

  it("a delete reaches the other device, and an older copy sent later cannot bring the meal back", async () => {
    const m = await saveMeal({ date: "2026-12-24", eaten_at: NOON, name: "Lunch", serves: 1, source: "search", ingredients: [tofu] });
    await goOnlineAndFlush();
    net.onLine = false;
    await deleteMeal(m.id);
    await goOnlineAndFlush();
    expect((await stored(m.id))?.deleted_at).toBeTruthy();
    expect((await alice.client.from("meals").upsert({ ...m, name: "Old copy", user_id: alice.id })).error).toBeNull();
    expect(await stored(m.id)).toMatchObject({ name: "Lunch", deleted_at: expect.any(String) });
    // The other device still has it.
    await db.meals.put(m);
    await pullFood();
    expect(await mealsOn("2026-12-24")).toEqual([]);
  });

  it("the largest rows the app lets through fit the size checks", async () => {
    const wide = (n: number) => "\u{20BB7}".repeat(n);
    const nutrients = Object.fromEntries(Object.keys(NUTRIENTS).map((k) => [k, 123456.78901234567]));
    const big = { food_id: wide(100), name: wide(200), grams: 12345.678901234567, unit: wide(40), amount: 12345.678901234567, rough: true, per100: nutrients };
    const ingredients = Array(100).fill(big);
    await saveMeal({ date: "2026-12-24", eaten_at: NOON, name: wide(200), serves: 1, source: "photo", ingredients, ai_guess: { ingredients, missing: Array(100).fill({ name: wide(200), grams: 12345.678901234567 }) } });
    await saveUserFood({ kind: "dish", name: wide(200), serves: 1, ingredients, per100: null, units: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${wide(38)}${i}`, 12345.678901234567])) });
    await saveUserFood({ kind: "manual", name: "x", serves: null, ingredients: null, per100: nutrients, units: null });
    // The longest log: many past changes, still under the cap.
    const period = { id: randomUUID(), name: wide(200), nutrients, from: "2025-01-01", until: "2025-01-02" };
    await db.food_settings.put({ id: "food", ...DEFAULT_FOOD_SETTINGS, supplement_log: Array(470).fill(period), updated_at: NOON });
    await saveFoodSettings({
      never_suggest: Array.from({ length: 100 }, (_, i) => `${wide(97)}${i}`),
      supplements: Array.from({ length: 30 }, () => ({ id: randomUUID(), name: wide(200), on: true, nutrients })),
    });
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
  });
});
