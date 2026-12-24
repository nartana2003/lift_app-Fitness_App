import type { FoodFile } from "./types";

let pending: Promise<FoodFile | null> | null = null;

async function fetchFoods(): Promise<FoodFile | null> {
  try {
    const res = await fetch("/foods.json");
    if (!res.ok) return null;
    const file = (await res.json()) as FoodFile;
    return Array.isArray(file?.foods) && Array.isArray(file.attribution) ? file : null;
  } catch {
    return null;
  }
}

/**
 * The built-in food database, fetched once. Null when it cannot be loaded
 * (absent, offline and not cached, or malformed); the next call tries again.
 */
export function loadFoods(): Promise<FoodFile | null> {
  pending ??= fetchFoods().then((file) => {
    if (!file) pending = null;
    return file;
  });
  return pending;
}
