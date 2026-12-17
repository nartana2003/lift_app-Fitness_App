// Exercises the user picked to replace a catch-up suggestion, kept for the current
// week so they survive the trip to the Exercises tab and back. Browser storage only.
import { MAX_SETS } from "./catchUp";

const KEY = "lift.catchUpSwaps";

/** "date|original exercise id" -> the exercise the user picked instead. */
export type Swaps = Record<string, string>;

export const swapKey = (date: string, exerciseId: string) => `${date}|${exerciseId}`;

export function loadSwaps(week: string): Swaps {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return raw && raw.week === week && raw.swaps && typeof raw.swaps === "object" ? raw.swaps : {};
  } catch {
    return {};
  }
}

export function saveSwap(week: string, date: string, exerciseId: string, pickedId: string) {
  try {
    const swaps = loadSwaps(week);
    // Picking the original back removes the swap.
    if (pickedId === exerciseId) delete swaps[swapKey(date, exerciseId)];
    else swaps[swapKey(date, exerciseId)] = pickedId;
    localStorage.setItem(KEY, JSON.stringify({ week, swaps }));
  } catch {
    // Storage can be unavailable; the swap is then simply not remembered.
  }
}

type Addition = { exercise_id: string; date: string; sets: number; reason: string; in_routine?: boolean; muscle: string };

/** A share of one entry's sets that is added, and remembered as added, on its own. */
export type AddPart = { key: string; sets: number };

/** The parts of one entry: a swapped or merged entry lists them, any other is a single part. */
export const addParts = (a: { date: string; exercise_id: string; sets: number; parts?: AddPart[] }): AddPart[] =>
  a.parts ?? [{ key: swapKey(a.date, a.exercise_id), sets: a.sets }];

/**
 * The plan with the user's picks put in place. A swapped item keeps its muscle and
 * sets, remembers the exercise it replaced (`orig`) and, if the pick is already on
 * that day, its sets join that exercise instead of listing it twice. Each pick stays
 * a part of its own (`parts`), so sets joining an exercise already added can still be added.
 */
export function applySwaps<A extends Addition>(additions: A[], swaps: Swaps): (A & { orig?: string; parts?: AddPart[] })[] {
  const out: (A & { orig?: string; parts?: AddPart[] })[] = [];
  for (const a of additions) {
    const pick = swaps[swapKey(a.date, a.exercise_id)];
    const item: A & { orig?: string; parts?: AddPart[] } = pick
      ? { ...a, exercise_id: pick, orig: a.exercise_id, in_routine: false, reason: `Your pick for ${a.muscle}`, parts: [{ key: `${swapKey(a.date, pick)}|${a.exercise_id}`, sets: a.sets }] }
      : a;
    // The pick may already be on that day, before or after this item: one entry, sets added up.
    const twin = out.find((o) => o.date === item.date && o.exercise_id === item.exercise_id);
    if (!twin) {
      out.push(item);
      continue;
    }
    // The exercise's own suggestion keeps its sets first; the cap trims what joins it.
    const [first, second] = item.orig ? [twin, item] : [item, twin];
    const parts: AddPart[] = [];
    let total = 0;
    for (const p of [...addParts(first), ...addParts(second)]) {
      const sets = Math.min(p.sets, MAX_SETS - total);
      if (sets > 0) parts.push({ key: p.key, sets });
      total += sets;
    }
    twin.parts = parts;
    twin.sets = total;
  }
  return out;
}

const OPEN_KEY = "lift.catchUpOpen";

/** The days left open in the Catch up plan, for this browser tab. */
export function loadOpenDays(): string[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "null");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveOpenDays(days: string[]) {
  try {
    sessionStorage.setItem(OPEN_KEY, JSON.stringify(days));
  } catch {
    // Storage can be unavailable; the days then start closed again.
  }
}

const SCROLL_KEY = "lift.catchUpScroll";

/** Remembers where the page is scrolled, so coming back from the Exercises tab lands in the same place. */
export function rememberScroll() {
  try {
    sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY)));
  } catch {
    // Storage can be unavailable; the page then opens at the top as before.
  }
}

/** Scrolls back to the remembered spot once (the page may still be growing, so it tries again shortly). */
export function restoreScroll() {
  try {
    const y = Number(sessionStorage.getItem(SCROLL_KEY));
    sessionStorage.removeItem(SCROLL_KEY);
    if (!y) return;
    window.scrollTo(0, y);
    setTimeout(() => window.scrollTo(0, y), 150);
  } catch {
    // Nothing to restore.
  }
}
