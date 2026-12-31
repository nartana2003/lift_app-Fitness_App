import type { FoodFile } from "./types";

let pending: Promise<FoodFile | null> | null = null;

async function fetchFoods(url = "/foods.json"): Promise<FoodFile | null> {
  try {
    const res = await fetch(url);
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

/**
 * The database straight from the server. The service worker (public/sw.js) answers the
 * plain address from its copy first, which lacks foods added since; it leaves this one alone.
 */
export async function freshFoods(): Promise<FoodFile | null> {
  const file = await fetchFoods("/foods.json?fresh");
  if (file) pending = Promise.resolve(file);
  return file;
}
