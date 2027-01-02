"use client";

// The food log: meals, the user's own foods and the food settings. Every write lands
// in Dexie and the outbox together and syncs with the later change winning (sync.ts).
// A delete marks the row (deleted_at) so it reaches the user's other devices. A row
// that is not usable throws and stores nothing, as the server would refuse it.
import { supabaseConfigured } from "@/lib/supabase/configured";
import { after } from "../nextTarget";
import { db, FOOD_SETTINGS_ID, uuid, type FoodSettingsRow, type MealRow, type Supplement, type SupplementPeriod, type UserFoodRow } from "../offline/db";
import { queueMealPhotoDelete } from "../offline/mealPhotoSync";
import { foodSettingsFromRemote, MAX_SUPPLEMENT_PERIODS, mealFromRemote, userFoodFromRemote } from "../offline/remote";
import { FOOD_SETTINGS_LOADED_KEY, writeAndQueue } from "../offline/sync";
import { dayKey } from "../planner";
import type { GoalAnswer } from "./learn";
import { VITAMINS_AND_MINERALS } from "./types";

/** A meal to log, or with `id` the changed version of one. Leaving photo_path or ai_guess out keeps the one it has. */
export type MealInput = Omit<MealRow, "id" | "photo_path" | "updated_at" | "deleted_at"> & { id?: string; photo_path?: string | null };
/** A food to add to the user's own, or with `id` the changed version of one. */
export type UserFoodInput = Omit<UserFoodRow, "id" | "updated_at" | "deleted_at"> & { id?: string };
export type FoodSettings = Omit<FoodSettingsRow, "id" | "updated_at">;

/** meta key: the user closed the first-time setup without finishing it. */
export const FOOD_SETUP_CLOSED_KEY = "food:setup_closed";
export const closeFoodSetup = () => db.meta.put({ key: FOOD_SETUP_CLOSED_KEY, value: true });

/** meta key: the last answer to a suggested calorie goal (GoalAnswer in learn.ts). */
export const FOOD_GOAL_ANSWER_KEY = "food:goal_answer";
export const answerGoal = (answer: GoalAnswer) => db.meta.put({ key: FOOD_GOAL_ANSWER_KEY, value: answer });

/** The settings before the user has saved any. */
export const DEFAULT_FOOD_SETTINGS: FoodSettings = {
  activity: null,
  kcal_goal: null,
  protein_goal: null,
  tracked: [...VITAMINS_AND_MINERALS],
  supplements: [],
  supplement_log: [],
  diet: "anything",
  never_suggest: [],
};

/** Saves a meal, with its photo if it has a new one. Saving one that was deleted brings it back (undo). */
export async function saveMeal(input: MealInput, now = new Date(), photo?: Blob): Promise<MealRow> {
  let row!: MealRow;
  await writeAndQueue([db.meals, db.meal_photos], async () => {
    const id = input.id ?? uuid();
    const prev = await db.meals.get(id);
    const photo_path = input.photo_path === undefined ? (prev?.photo_path ?? null) : input.photo_path;
    const ai_guess = input.ai_guess ?? prev?.ai_guess;
    const clean = mealFromRemote({ ...input, id, photo_path, ai_guess, updated_at: after(prev?.updated_at, now), deleted_at: null });
    if (!clean) throw new Error("Not a usable meal");
    row = clean;
    await db.meals.put(row);
    if (photo) await db.meal_photos.put({ id, blob: photo });
    return [{ table: "meals", op: "upsert", row }];
  });
  return row;
}

/** Deletes a meal, and its photo here and on the server. */
export async function deleteMeal(id: string, now = new Date()): Promise<void> {
  await writeAndQueue([db.meals, db.meal_photos, db.meta], async () => {
    const prev = await db.meals.get(id);
    if (!prev || prev.deleted_at) return [];
    const at = after(prev.updated_at, now);
    const row: MealRow = { ...prev, photo_path: null, updated_at: at, deleted_at: at };
    await db.meals.put(row);
    if (prev.photo_path || (await db.meal_photos.get(id))) await queueMealPhotoDelete(id);
    return [{ table: "meals", op: "upsert", row }];
  });
}

/** The meals of one day (YYYY-MM-DD), in the order they were eaten. */
export async function mealsOn(date: string): Promise<MealRow[]> {
  const rows = await db.meals.where("date").equals(date).toArray();
  return rows.filter((m) => !m.deleted_at).sort((a, b) => a.eaten_at.localeCompare(b.eaten_at));
}

/**
 * The id of the meal whose photo stands for this one: its own id, or for a saved food
 * or a repeated photo meal without a photo, the latest earlier meal of the same name
 * that has one. The photo is only shown, never copied. Works in useLiveQuery.
 */
export async function photoMealId(id: string): Promise<string> {
  const meal = await db.meals.get(id);
  if (!meal || meal.photo_path || (meal.source !== "saved" && meal.source !== "photo") || (await db.meal_photos.get(id))) return id;
  const name = meal.name.trim().toLowerCase();
  const here = new Set(await db.meal_photos.toCollection().primaryKeys());
  const earlier = await db.meals
    .where("date")
    .belowOrEqual(meal.date)
    .filter((m) => m.id !== id && !m.deleted_at && m.eaten_at <= meal.eaten_at && (!!m.photo_path || here.has(m.id)) && m.name.trim().toLowerCase() === name)
    .toArray();
  return earlier.reduce<MealRow | null>((last, m) => (last && last.eaten_at >= m.eaten_at ? last : m), null)?.id ?? id;
}

/** The meals of the days from `from` to `to` (YYYY-MM-DD, both counted), oldest first. */
export async function mealsBetween(from: string, to: string): Promise<MealRow[]> {
  const rows = await db.meals.where("date").between(from, to, true, true).toArray();
  return rows.filter((m) => !m.deleted_at).sort((a, b) => a.eaten_at.localeCompare(b.eaten_at));
}

/** Saves one of the user's own foods. Saving one that was deleted brings it back (undo). */
export async function saveUserFood(input: UserFoodInput, now = new Date()): Promise<UserFoodRow> {
  let row!: UserFoodRow;
  await writeAndQueue([db.foods], async () => {
    const id = input.id ?? uuid();
    const prev = await db.foods.get(id);
    const clean = userFoodFromRemote({ ...input, id, updated_at: after(prev?.updated_at, now), deleted_at: null });
    if (!clean) throw new Error("Not a usable food");
    row = clean;
    await db.foods.put(row);
    return [{ table: "foods", op: "upsert", row }];
  });
  return row;
}

/** Meals already logged with the food keep their own copy of its values. */
export async function deleteUserFood(id: string, now = new Date()): Promise<void> {
  await writeAndQueue([db.foods], async () => {
    const prev = await db.foods.get(id);
    if (!prev || prev.deleted_at) return [];
    const at = after(prev.updated_at, now);
    const row: UserFoodRow = { ...prev, updated_at: at, deleted_at: at };
    await db.foods.put(row);
    return [{ table: "foods", op: "upsert", row }];
  });
}

/** The user's own foods, by name. */
export async function userFoods(): Promise<UserFoodRow[]> {
  const rows = await db.foods.toArray();
  return rows.filter((f) => !f.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
}

const settingsOf = (row: FoodSettingsRow | undefined): FoodSettings => {
  if (!row) return DEFAULT_FOOD_SETTINGS;
  const { activity, kcal_goal, protein_goal, tracked, supplements, supplement_log, diet, never_suggest } = row;
  return { activity, kcal_goal, protein_goal, tracked, supplements, supplement_log, diet, never_suggest };
};

export async function foodSettings(): Promise<FoodSettings> {
  return settingsOf(await db.food_settings.get(FOOD_SETTINGS_ID));
}

/**
 * False until this device has heard from the server what settings the account has
 * (none included). A setup screen waits for it before it shows or saves anything.
 * Always true without Supabase. Works in useLiveQuery.
 */
export async function foodSettingsLoaded(): Promise<boolean> {
  return !supabaseConfigured || (await db.meta.get(FOOD_SETTINGS_LOADED_KEY)) !== undefined;
}

/** The supplements that count on a day (YYYY-MM-DD), each with its dose on that day. */
export function supplementsOn(settings: Pick<FoodSettings, "supplement_log">, date: string): SupplementPeriod[] {
  return settings.supplement_log.filter((p) => p.from <= date && (p.until === null || date < p.until));
}

/** The log after the list becomes `list` on `today`: what changed ends and starts again today, days before it stay. */
function logSupplements(log: readonly SupplementPeriod[], list: readonly Supplement[], today: string): SupplementPeriod[] {
  const same = (p: SupplementPeriod, s: Supplement) => p.id === s.id && p.name === s.name && JSON.stringify(p.nutrients) === JSON.stringify(s.nutrients);
  const on = list.filter((s) => s.on);
  const kept = log
    .map((p) => (p.until === null && !on.some((s) => same(p, s)) ? { ...p, until: today } : p))
    // Started and ended on the same day (or a clock put back): it never counted for a whole day.
    .filter((p) => p.until === null || p.from < p.until);
  const started = on.filter((s) => !kept.some((p) => p.until === null && same(p, s))).map(({ id, name, nutrients }) => ({ id, name, nutrients, from: today, until: null }));
  const next = [...kept, ...started];
  // Past the cap the oldest ended ones go, so a change can always be saved.
  let extra = next.length - MAX_SUPPLEMENT_PERIODS;
  return next.filter((p) => p.until === null || extra-- <= 0);
}

/**
 * Changes some of the settings. A field left out or undefined keeps its value; null
 * clears a goal or the activity. A change to the supplements counts from today (the
 * day of `now`). The row syncs as a whole: when two devices change different settings
 * before syncing, the later device's row is the one kept. A save made before
 * foodSettingsLoaded gets the oldest change time, so it never replaces settings the
 * account already has.
 */
export async function saveFoodSettings(change: Partial<Omit<FoodSettings, "supplement_log">>, now = new Date()): Promise<FoodSettings> {
  let row!: FoodSettingsRow;
  await writeAndQueue([db.food_settings, db.meta], async () => {
    const prev = await db.food_settings.get(FOOD_SETTINGS_ID);
    const at = after(prev?.updated_at, (await foodSettingsLoaded()) ? now : new Date(0));
    const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    const clean = foodSettingsFromRemote({ ...settingsOf(prev), ...set, supplement_log: prev?.supplement_log ?? [], updated_at: at });
    if (!clean) throw new Error("Not usable food settings");
    row = { ...clean, supplement_log: logSupplements(clean.supplement_log, clean.supplements, dayKey(now)) };
    await db.food_settings.put(row);
    return [{ table: "food_settings", op: "upsert", row }];
  });
  return settingsOf(row);
}
