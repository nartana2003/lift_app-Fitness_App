// What the user changed in the meals the AI logged: its first guess (meals.ai_guess)
// against the meal as it is now. Pure: no Dexie, no React. A meal that was not
// changed is "not corrected", which does not mean it was right.
import type { MealIngredient, MealRow } from "../offline/db";

export type FixKind = "amount" | "food" | "missed";

export type Fix =
  | { kind: "amount"; name: string; by: number }
  /** `to` is left out when the AI's food was removed and nothing took its place. */
  | { kind: "food"; from: string; to?: string }
  | { kind: "missed"; name: string };

export type TopFix = { key: string; title: string; line: string; times: number; mealId: string };

export type FixSummary = {
  /** Meals the AI logged, and how many of them were changed. */
  meals: number;
  fixed: number;
  counts: Record<FixKind, number>;
  top: TopFix[];
};

const same = (a: MealIngredient, b: MealIngredient) => a.food_id === b.food_id || a.name.toLowerCase() === b.name.toLowerCase();

/** Smaller differences come from rounding amounts for Fix it. */
const changed = (guess: number, now: number) => Math.abs(now - guess) >= 1;

export function fixesOf(meal: Pick<MealRow, "ai_guess" | "ingredients">): Fix[] {
  if (!meal.ai_guess) return [];
  const left = [...meal.ingredients];
  const fixes: Fix[] = [];
  const unmatched: MealIngredient[] = [];
  for (const guess of meal.ai_guess.ingredients) {
    const at = left.findIndex((i) => same(i, guess));
    if (at < 0) {
      unmatched.push(guess);
      continue;
    }
    const [now] = left.splice(at, 1);
    if (changed(guess.grams, now.grams)) fixes.push({ kind: "amount", name: now.name, by: now.grams - guess.grams });
  }
  // A food that went and one that came are taken to be a swap, in the order listed.
  unmatched.forEach((guess, i) => fixes.push({ kind: "food", from: guess.name, to: left[i]?.name }));
  for (const added of left.slice(unmatched.length)) fixes.push({ kind: "missed", name: added.name });
  return fixes;
}

const groupOf = (f: Fix) => (f.kind === "food" ? `food:${f.from}>${f.to ?? ""}` : f.kind === "amount" ? `amount:${f.name}:${f.by > 0}` : `missed:${f.name}`).toLowerCase();

function describe(f: Fix, grams: number): { title: string; line: string } {
  if (f.kind === "missed") return { title: f.name, line: "AI missed it" };
  if (f.kind === "food") return f.to ? { title: f.to, line: `AI said ${f.from}` } : { title: f.from, line: "AI added it, you removed it" };
  return { title: f.name, line: `AI guessed about ${Math.round(grams)} g too ${f.by > 0 ? "low" : "high"}` };
}

/** The meals of one month (YYYY-MM). `top` holds the three changes made most often. */
export function summariseFixes(meals: readonly MealRow[], month: string): FixSummary {
  const counts: Record<FixKind, number> = { amount: 0, food: 0, missed: 0 };
  const groups = new Map<string, { fix: Fix; times: number; grams: number; meal: MealRow }>();
  let total = 0;
  let fixed = 0;
  const ours = meals.filter((m) => !m.deleted_at && m.ai_guess && m.date.startsWith(month)).sort((a, b) => a.eaten_at.localeCompare(b.eaten_at));
  for (const meal of ours) {
    total++;
    const fixes = fixesOf(meal);
    if (fixes.length) fixed++;
    for (const fix of fixes) {
      counts[fix.kind]++;
      const key = groupOf(fix);
      const group = groups.get(key) ?? { fix, times: 0, grams: 0, meal };
      // The latest meal gives the photo.
      groups.set(key, { fix, times: group.times + 1, grams: group.grams + (fix.kind === "amount" ? Math.abs(fix.by) : 0), meal });
    }
  }
  const top = [...groups]
    .sort(([, a], [, b]) => b.times - a.times || b.meal.eaten_at.localeCompare(a.meal.eaten_at))
    .slice(0, 3)
    .map(([key, g]) => ({ key, ...describe(g.fix, g.grams / g.times), times: g.times, mealId: g.meal.id }));
  return { meals: total, fixed, counts, top };
}

/** The month before a YYYY-MM month. */
export function monthBefore(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
