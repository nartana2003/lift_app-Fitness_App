// Whether the food log could explain a stalled lift: the average of the full days in the last
// four weeks against the goals. Pure.
import type { GoalType } from "../goals";
import { fmtNutrient, fmtValue } from "./day";
import { FULL_DAYS, loggedInFull } from "./learn";
import { LOW, NEAR } from "./trends";

type Key = "kcal" | "protein";
export type LowFood = { key: Key; average: number; goal: number };

export type FoodReason =
  | { status: "low"; low: LowFood[]; logged: number }
  | { status: "fine" }
  /** Some food is logged, but not enough to say anything. */
  | { status: "few"; logged: number };

export type FoodReasonInput = {
  /** The finished days, today left out. A value is undefined with nothing logged or a food that does not list it. */
  days: readonly { date: string; kcal: number | undefined; protein: number | undefined }[];
  goals: Record<Key, number | null>;
  goalType: GoalType;
};

/** Null when there is nothing to say: no food, no goals, or an average that is neither low nor near the goals. */
export function foodReason({ days, goals, goalType }: FoodReasonInput): FoodReason | null {
  if (!goals.kcal && !goals.protein) return null;
  const full = loggedInFull(days);
  if (!full.length) return null;
  if (full.length < FULL_DAYS) return { status: "few", logged: full.length };

  const judged = (["kcal", "protein"] as const).flatMap((key) => {
    const goal = goals[key];
    const values = full.map((d) => d[key]).filter((v): v is number => v !== undefined);
    if (!goal || values.length < FULL_DAYS) return [];
    return [{ key, goal, average: values.reduce((a, b) => a + b, 0) / values.length, logged: values.length }];
  });
  const low = judged.filter((j) => j.average / j.goal < LOW);
  if (low.length) return { status: "low", low: low.map(({ key, goal, average }) => ({ key, goal, average })), logged: Math.min(...low.map((j) => j.logged)) };
  // Someone losing fat eats under what they burn on purpose, so "enough" would be wrong for them.
  const fine = goalType !== "fat_loss" && judged.length === 2 && judged.every((j) => j.average / j.goal >= 1 - NEAR);
  return fine ? { status: "fine" } : null;
}

const both = (low: readonly LowFood[], text: (l: LowFood) => string) => low.map(text).join(" and ");

export const lowTitle = (low: readonly LowFood[]) => `Low ${both(low, (l) => (l.key === "kcal" ? "calories" : "protein"))} might be why`;

/** `first`: food is worth trying before the workout is changed. */
export const lowAdvice = (low: readonly LowFood[], first: boolean) =>
  `Try eating closer to ${both(low, (l) => fmtNutrient(l.key, l.goal))}${first ? " for 2 weeks before changing your workout" : " a day too"}.`;

/** The same in one piece, for the workout and the summaries. */
export const lowText = (low: readonly LowFood[]) =>
  `${lowTitle(low)}. You averaged ${both(low, (l) => fmtNutrient(l.key, l.average))} a day. ${lowAdvice(low, true)}`;

/** "70" and "120 g", as the Food tab writes them. */
export const lowAmounts = (l: LowFood) => ({ average: fmtValue(l.key, l.average), goal: fmtNutrient(l.key, l.goal) });
