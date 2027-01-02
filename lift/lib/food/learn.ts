// A calorie goal learned from the food log and the weigh-ins: what was eaten, less the
// energy the weight gained (or plus what it lost), is what was burned. Pure.
import type { GoalType } from "../goals";
import { goalPercent, leastGoal, MAX_AGE, MIN_AGE, weightOk, type Body } from "./goals";
import { ageOn } from "./targets";

/** How many finished days are looked at. */
export const LEARN_DAYS = 28;
export const FULL_DAYS = 14;
export const WEIGH_INS = 6;
/** The first and last weigh-in must be this far apart: over less, water hides the trend. Three weeks of weigh-ins every third day put what is burned within about 175 kcal half the time, four weeks within about 125. */
export const WEIGH_IN_SPREAD = 20;
/** Days before another goal is suggested on the Food screen after Use or Not now. */
export const QUIET_DAYS = 14;
/** The most one suggestion moves the goal: a few weigh-ins still leave room for error. */
export const MOST_CHANGE = 250;
/** A goal this close is right. */
const CLOSE = 75;
/** Energy in a kilogram of body weight. */
const KCAL_PER_KG = 7700;
/** A day under this, or under half the usual day, was not logged in full. */
const LEAST_KCAL = 500;

export type LearnInput = {
  /** The finished days, today left out. `kcal` is undefined with nothing logged or a food without calories. */
  days: readonly { date: string; kcal: number | undefined }[];
  /** Weights in kg over the same days and today, any order. */
  weights: readonly { date: string; value: number }[];
  body: Body;
  goalType: GoalType;
  /** The goal in use, the user's own or the worked-out one. */
  current: number | null;
  today: string;
};

export type Learned =
  | { status: "learning"; fullDays: number; weighIns: number; spread: boolean }
  /** Enough was logged, but it cannot be right: food is missing, or the weights are off. */
  | { status: "unsure"; low: boolean }
  /** `perWeek` is the change in kg a week; `goal` is what to eat a day. */
  | { status: "ready" | "right"; burn: number; eaten: number; perWeek: number; goal: number };

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 864e5);
const nearest = (n: number, step: number) => Math.round(n / step) * step;

/** The days logged in full: a day far below the usual one is most likely missing meals. */
export function loggedInFull<T extends { kcal: number | undefined }>(days: readonly T[]): (T & { kcal: number })[] {
  const logged = days.filter((d): d is T & { kcal: number } => d.kcal !== undefined && d.kcal >= LEAST_KCAL);
  const sorted = logged.map((d) => d.kcal).sort((a, b) => a - b);
  const usual = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return logged.filter((d) => d.kcal >= usual / 2);
}

/** The calories of those days. */
export const fullDays = (days: LearnInput["days"]): number[] => loggedInFull(days).map((d) => d.kcal);

/** Kilograms a day, by the straight line that fits the weights best. */
function trend(weights: LearnInput["weights"]): number {
  const x = weights.map((w) => dayNumber(w.date));
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = weights.reduce((a, w) => a + w.value, 0) / x.length;
  const over = weights.reduce((a, w, i) => a + (x[i] - mx) * (w.value - my), 0);
  const under = x.reduce((a, v) => a + (v - mx) ** 2, 0);
  return under ? over / under : 0;
}

/** Undefined for someone it is not for: under 18, or with no birth date, weight or height. */
export function learnGoal({ days, weights, body, goalType, current, today }: LearnInput): Learned | undefined {
  const age = ageOn(body.birth_date, today);
  const { weight, height, gender } = body;
  if (age === undefined || age < MIN_AGE || age >= MAX_AGE || !weightOk(weight) || !height) return undefined;

  const full = fullDays(days);
  const from = dayNumber(today) - LEARN_DAYS;
  const weighed = weights.filter((w) => weightOk(w.value) && dayNumber(w.date) >= from && w.date <= today);
  const at = weighed.map((w) => dayNumber(w.date));
  const spread = at.length > 0 && Math.max(...at) - Math.min(...at) >= WEIGH_IN_SPREAD;
  if (full.length < FULL_DAYS || weighed.length < WEIGH_INS || !spread) return { status: "learning", fullDays: full.length, weighIns: weighed.length, spread };

  const eaten = full.reduce((a, b) => a + b, 0) / full.length;
  const perDay = trend(weighed);
  const burned = eaten - perDay * KCAL_PER_KG;
  // Nobody up and about burns less than at rest, and few burn 2.5 times it. Halfway between the two formulas when the sex is not known.
  const resting = 10 * weight + 6.25 * height - 5 * age + (gender === "male" ? 5 : gender === "female" ? -161 : -78);
  if (burned < resting * 1.05 || burned > resting * 2.5) return { status: "unsure", low: burned < resting * 1.05 };

  // No cut for someone already underweight.
  const percent = weight / (height / 100) ** 2 < 18.5 ? Math.max(0, goalPercent(goalType)) : goalPercent(goalType);
  let goal = (burned * (100 + percent)) / 100;
  if (current !== null) goal = Math.min(current + MOST_CHANGE, Math.max(current - MOST_CHANGE, goal));
  goal = Math.max(leastGoal(gender), nearest(goal, 25));
  const right = current !== null && Math.abs(goal - current) < CLOSE;
  return { status: right ? "right" : "ready", burn: nearest(burned, 25), eaten: nearest(eaten, 10), perWeek: perDay * 7, goal };
}

/** The last answer to a suggestion, kept on this device only. */
export type GoalAnswer = { date: string; used: number | null };

/** Whether the user answered so recently that the Food screen stays quiet. */
export const answeredLately = (answer: GoalAnswer | undefined, today: string) => !!answer && dayNumber(today) - dayNumber(answer.date) < QUIET_DAYS;
