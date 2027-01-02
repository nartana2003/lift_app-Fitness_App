// Asks the server what a photo or a sentence holds (POST /api/ai/log-food) and turns
// the answer into ingredients. Every nutrient value comes from the food database or
// the user's own foods, never from the answer.
import type { MealIngredient, UserFoodRow } from "../offline/db";
import { ingredientOf, oneServe, round2 } from "./day";
import { freshFoods, loadFoods } from "./load";
import { userFoods } from "./log";
import type { Food } from "./types";

/** As the server takes (lib/ai/log-food.ts; ask.test.ts checks they are equal). */
export const MAX_TEXT = 1000;
export const MAX_ITEMS = 40;

type Named = { name: string; grams: number };
type Item = Named & { food_id: string | null; item: number | null; own?: number | null; rough: boolean };
type Question = { photo: { media_type: string; data: string } } | { text: string; current?: Named[]; own?: Named[] };

/** `noFood`: the question was read but no usable food came out of it. */
export type Found = { ok: true; ingredients: MealIngredient[]; missing: Named[] } | { ok: false; noFood: boolean; message: string };

const failed = (message: string): Found => ({ ok: false, noFood: false, message });

export const MSG_OFFLINE = "You are offline. Connect to the internet, or use the food database.";
export const MSG_UNAVAILABLE = "This needs AI, which is not available right now. The food database still works.";
export const MSG_SIGN_IN = "Sign in to use this. The food database still works.";
export const MSG_BUSY = "Too many requests. Wait a few minutes, or use the food database.";
export const MSG_FAILED = "Something went wrong. Try again, or use the food database.";
export const MSG_NO_FOOD_PHOTO = "Try again closer, in better light, or describe the meal instead.";
export const MSG_NO_FOOD = "Could not find a food in that. Try other words, or use the food database.";
export const MSG_TOO_MANY = `Fix it works on up to ${MAX_ITEMS} ingredients. Tap an ingredient to change it instead.`;
export const MSG_REFUSED = "Some of the text cannot be sent, such as < or > signs. Take them out of your words or the food names, then try again.";
const MESSAGES: Record<number, string> = { 401: MSG_SIGN_IN, 429: MSG_BUSY, 503: MSG_UNAVAILABLE };

const readItems = (body: unknown): Item[] | null => {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.every((i) => i && typeof i.name === "string" && Number.isFinite(i.grams)) ? (items as Item[]) : null;
};

/** Grams in one serve of the user's own food: 0 when that is not known. */
const serveGrams = (f: UserFoodRow) => (f.per100 ? (f.units?.serve ?? 0) : oneServe(f).reduce((n, i) => n + i.grams, 0));

/** `grams` of a food as ingredients: a saved food or dish becomes its own ingredients in proportion. */
function madeOf(food: Food | UserFoodRow, grams: number, rough: boolean): MealIngredient[] {
  if (!food.per100) {
    const share = grams / serveGrams(food as UserFoodRow);
    return oneServe(food as UserFoodRow).map((i) => ({ ...i, grams: i.grams * share, amount: i.amount * share, rough }));
  }
  const whole = (grams < 10 ? round2(grams) : Math.round(grams)) || grams;
  return [{ ...ingredientOf({ id: food.id, name: food.name, per100: food.per100 }, whole, "g")!, rough }];
}

/** The user's own foods that the words may mean: a word of the name is in them. */
const ownIn = (own: readonly UserFoodRow[], text: string) =>
  own.filter((f) => serveGrams(f) > 0 && f.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length > 2 && text.toLowerCase().includes(w))).slice(0, MAX_ITEMS);

/**
 * The ingredients of an answer, and the foods that matched nothing. The user's own food,
 * saved food or dish wins over the database: the one the answer points at in `offered`,
 * else one of the same name. An ingredient of the meal being corrected keeps its own
 * values and unit; the positions after those are the foods that were `uncounted`.
 */
export function ingredientsFrom(
  items: readonly Item[],
  foods: readonly Food[],
  own: readonly UserFoodRow[],
  current: readonly MealIngredient[],
  uncounted: readonly Named[] = [],
  offered: readonly UserFoodRow[] = [],
) {
  const ingredients: MealIngredient[] = [];
  const missing: Named[] = [];
  for (const { name, food_id, item, own: mine, grams, rough } of items) {
    if (item !== null && uncounted[item - current.length]) {
      missing.push({ name: uncounted[item - current.length].name, grams });
      continue;
    }
    const kept = item === null ? undefined : current[item];
    if (kept) {
      // Within what rounding the amount for the question can change.
      const same = Math.abs(grams - kept.grams) <= (kept.grams >= 10 ? 0.99 : kept.grams * 0.06);
      if (same) ingredients.push(kept);
      else if (kept.grams > 0) ingredients.push({ ...kept, grams, amount: (kept.amount * grams) / kept.grams, rough });
      else ingredients.push({ ...kept, grams, unit: "g", amount: grams, rough });
      continue;
    }
    const food =
      (typeof mine === "number" ? offered[mine] : undefined) ??
      own.find((f) => f.name.toLowerCase() === name.trim().toLowerCase() && (f.per100 || serveGrams(f) > 0)) ??
      foods.find((f) => f.id === food_id);
    if (food && grams > 0) ingredients.push(...madeOf(food, grams, rough));
    else missing.push({ name, grams });
  }
  return { ingredients, missing };
}

/**
 * Never rejects. For a correction, `current` is the meal's ingredients and `uncounted`
 * the foods it still lacks, so a correction can replace, keep or drop those too.
 */
export async function findFoods(
  question: { photo: string } | { text: string },
  current: readonly MealIngredient[] = [],
  signal?: AbortSignal,
  uncounted: readonly Named[] = [],
): Promise<Found> {
  if (!navigator.onLine) return failed(MSG_OFFLINE);
  if (current.length + uncounted.length > MAX_ITEMS) return failed(MSG_TOO_MANY);
  const photo = "photo" in question ? /^data:([^;]+);base64,(.+)$/.exec(question.photo) : null;
  try {
    const own = await userFoods();
    const offered = "text" in question ? ownIn(own, question.text) : [];
    const named = (list: readonly Named[]) => list.map(({ name, grams }) => ({ name, grams }));
    const body: Question =
      "text" in question
        ? {
            text: question.text,
            ...(current.length ? { current: named([...current, ...uncounted]) } : {}),
            ...(offered.length ? { own: offered.map((f) => ({ name: f.name, grams: serveGrams(f) })) } : {}),
          }
        : { photo: { media_type: photo?.[1] ?? "", data: photo?.[2] ?? "" } };
    const [res, file] = await Promise.all([
      fetch("/api/ai/log-food", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }),
      loadFoods(),
    ]);
    if (res.status === 400 && "text" in question) return failed(MSG_REFUSED);
    if (!res.ok) return failed(MESSAGES[res.status] ?? MSG_FAILED);
    const items = readItems(await res.json());
    if (!items || !file) return failed(MSG_FAILED);
    // A food added to the database since this device kept its copy.
    const unknown = items.some((i) => i.food_id && !file.foods.some((f) => f.id === i.food_id));
    const { foods } = (unknown && (await freshFoods())) || file;
    const found = ingredientsFrom(items, foods, own, current, uncounted, offered);
    if (found.ingredients.length) return { ok: true, ...found };
    return {
      ok: false,
      noFood: true,
      message: found.missing.length ? `Not in the food database: ${found.missing.map((m) => m.name).join(", ")}. Add it by hand under Food database.` : photo ? MSG_NO_FOOD_PHOTO : MSG_NO_FOOD,
    };
  } catch {
    return failed(navigator.onLine ? MSG_FAILED : MSG_OFFLINE);
  }
}
