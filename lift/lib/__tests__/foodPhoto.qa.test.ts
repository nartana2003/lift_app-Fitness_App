import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MealIngredient } from "@/lib/offline/db";

// QA: photo and words logging. Small amounts, hostile answers, and meal photo sync races.
const UID = "11111111-1111-4111-8111-111111111111";
const cloud = vi.hoisted(() => ({
  uploads: 0,
  objects: new Map<string, Blob>(),
  onDownload: undefined as undefined | (() => Promise<unknown>),
}));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: UID } } } }) },
    storage: {
      from: () => ({
        upload: async (path: string, blob: Blob) => {
          cloud.uploads++;
          cloud.objects.set(path, blob);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => cloud.objects.delete(p));
          return { error: null };
        },
        download: async (path: string) => {
          await cloud.onDownload?.();
          return { data: cloud.objects.get(path) ?? null, error: null };
        },
      }),
    },
  }),
}));
vi.stubGlobal("navigator", { onLine: true });

const { db } = await import("@/lib/offline/db");
const { deleteMeal, saveMeal } = await import("@/lib/food/log");
const { fetchMealPhoto, syncMealPhotos } = await import("@/lib/offline/mealPhotoSync");
const { ingredientsFrom } = await import("@/lib/food/ask");
const { buildPrompt, parseResponse, validateInput } = await import("@/lib/ai/log-food");

const NOON = new Date("2026-12-24T02:00:00.000Z");
const meal = (ingredients: MealIngredient[] = []) => ({ date: "2026-12-24", eaten_at: NOON.toISOString(), name: "Lunch", serves: 1, source: "text" as const, ingredients });
const ing = (name: string, grams: number): MealIngredient => ({ food_id: `x:${name}`, name, grams, unit: "g", amount: grams, rough: false, per100: { sodium: 38000, kcal: 100 } });
const blob = () => new Blob(["photo"], { type: "image/jpeg" });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  cloud.objects.clear();
  cloud.uploads = 0;
  cloud.onDownload = undefined;
});
afterAll(() => vi.unstubAllGlobals());

/** What the model is shown for the meal, then the answer that keeps every ingredient as shown. */
function unchangedCorrection(current: MealIngredient[]) {
  const checked = validateInput({ text: "looks right", current: current.map(({ name, grams }) => ({ name, grams })) });
  if (!checked.ok) throw new Error("refused");
  const block = (buildPrompt(checked.input).messages[0].content as { text: string }[])[0].text;
  const shown = JSON.parse(block.replace(/<\/?user_data>/g, "")).current as { item: number; name: string; grams: number }[];
  const result = parseResponse({ items: shown.map((s) => ({ name: s.name, food: null, item: s.item, grams: s.grams, rough: false })) }, checked.input)!;
  return ingredientsFrom(result.items, [], [], current);
}

describe("a correction that changes nothing", () => {
  it("keeps a small ingredient, such as the salt in one serve of a dish", () => {
    const current = [ing("Rice", 200), ing("Salt", 0.4)];
    expect(unchangedCorrection(current).ingredients).toEqual(current);
  });

  it("keeps amounts that are thirds of a dish exactly", () => {
    const current = [ing("Rice", 200 / 3), ing("Dal", 100.5)];
    expect(unchangedCorrection(current).ingredients).toEqual(current);
  });
});

describe("a new food of under half a gram", () => {
  it("is not logged as 0 g", () => {
    const foods = [{ id: "afcd:saffron", name: "Saffron", per100: { kcal: 300 } }];
    const out = ingredientsFrom([{ name: "saffron", food_id: "afcd:saffron", item: null, grams: 0.3, rough: true }], foods, [], []);
    for (const i of out.ingredients) expect(i.grams).toBeGreaterThan(0);
  });
});

describe("hostile model answers", () => {
  const input = { text: "x", current: [{ name: "Rice", grams: 100 }] };
  it.each([
    [{ food: -1 }],
    [{ food: 1e9 }],
    [{ food: "3" }],
    [{ food: "__proto__" }],
    [{ item: 1 }],
    [{ item: -1 }],
    [{ grams: Number.NaN }],
    [{ grams: -5 }],
    [{ grams: Number.POSITIVE_INFINITY }],
    [{ grams: "200" }],
  ])("never invents a food or an amount for %o", (bad) => {
    const out = parseResponse({ items: [{ name: "a", food: null, item: null, grams: 100, rough: false, ...bad }] }, input)!;
    expect(out.items[0]).toMatchObject({ food_id: null, item: null });
    expect(Number.isFinite(out.items[0].grams)).toBe(true);
    expect(out.items[0].grams).toBeGreaterThanOrEqual(0);
  });

  it("refuses a photo answer that claims to keep an ingredient", () => {
    const out = parseResponse({ items: [{ name: "a", food: null, item: 0, grams: 100, rough: false }] }, { photo: { media_type: "image/jpeg", data: "" } })!;
    expect(out.items[0]).toMatchObject({ item: null, rough: true });
  });

  it("refuses a body with both a photo and words, or an extra key", () => {
    expect(validateInput({ photo: { media_type: "image/jpeg", data: "QUJD" }, text: "x" }).ok).toBe(false);
    expect(validateInput({ text: "x", system: "y" }).ok).toBe(false);
    expect(validateInput({ text: "x", current: [{ name: "a", grams: 1, per100: {} }] }).ok).toBe(false);
  });
});

describe("meal photo sync races", () => {
  const remote = async () => {
    const { id } = await saveMeal(meal(), NOON);
    const path = `${UID}/${id}.jpg`;
    await db.meals.update(id, { photo_path: path });
    cloud.objects.set(path, blob());
    return id;
  };

  it("two runs at once upload a photo once", async () => {
    await saveMeal(meal(), NOON, blob());
    await Promise.all([syncMealPhotos(), syncMealPhotos()]);
    expect(cloud.uploads).toBe(1);
  });

  it("a meal deleted while its photo downloads keeps no photo", async () => {
    const id = await remote();
    cloud.onDownload = () => deleteMeal(id);
    await fetchMealPhoto(id);
    expect(await db.meal_photos.count()).toBe(0);
  });

  it("another account taking the device over during a download gets nothing", async () => {
    const id = await remote();
    cloud.onDownload = () => db.meta.put({ key: "sync:owner", value: "someone-else" });
    await fetchMealPhoto(id);
    expect(await db.meal_photos.count()).toBe(0);
  });

  it("changing a logged meal later keeps its uploaded photo", async () => {
    const { id } = await saveMeal(meal(), NOON, blob());
    await syncMealPhotos();
    await saveMeal({ ...meal([ing("Rice", 100)]), id }, new Date(NOON.getTime() + 60_000));
    expect((await db.meals.get(id))?.photo_path).toBe(`${UID}/${id}.jpg`);
    await syncMealPhotos();
    expect(cloud.uploads).toBe(1);
  });
});
