// The daily calorie and protein targets: Mifflin-St Jeor resting energy, times an
// activity factor, adjusted for the training goal, and protein per kilogram. Pure.
import type { GoalType } from "../goals";
import type { ActivityLevel } from "../offline/db";
import type { Gender } from "../profile";
import { ageOn } from "./targets";

export const ACTIVITY: readonly { key: ActivityLevel; label: string; factor: number }[] = [
  { key: "sedentary", label: "Mostly sitting", factor: 1.2 },
  { key: "light", label: "Lightly active", factor: 1.375 },
  { key: "moderate", label: "Active", factor: 1.55 },
  { key: "very_active", label: "Very active", factor: 1.725 },
];

/** How far back workouts count towards the activity level. */
export const ACTIVITY_DAYS = 28;

/**
 * The activity level the logged workouts suggest, from the average a week over the
 * last four weeks (fewer for a newer user). Undefined with no recent workout.
 */
export function activityFromWorkouts(startedAt: readonly string[], firstStartedAt: string | undefined, now = new Date()): { level: ActivityLevel; perWeek: number } | undefined {
  const day = 864e5;
  const recent = startedAt.filter((s) => Date.parse(s) > now.getTime() - ACTIVITY_DAYS * day).length;
  if (!recent) return undefined;
  const age = firstStartedAt ? (now.getTime() - Date.parse(firstStartedAt)) / day : ACTIVITY_DAYS;
  const perWeek = recent / (Math.min(ACTIVITY_DAYS, Math.max(7, age)) / 7);
  const level: ActivityLevel = perWeek < 1 ? "sedentary" : perWeek < 3 ? "light" : perWeek < 5.5 ? "moderate" : "very_active";
  return { level, perWeek: Math.max(1, Math.round(perWeek)) };
}

export const PROTEIN_PER_KG = 1.6;
/** The formula is for adults: younger users type their own calories. */
export const MIN_AGE = 18;

/** An age from here up is a mistyped birth date (as ageFrom in lib/profile.ts). */
export const MAX_AGE = 120;

/** The change to calories for a training goal, in percent. */
export const goalPercent = (goal: GoalType): number => (goal === "build_muscle" ? 10 : goal === "fat_loss" ? -15 : 0);

export type Body = {
  gender: Gender | "";
  birth_date: string;
  /** kg and cm */
  weight?: number;
  height?: number;
};

export const weightOk = (kg: number | undefined): kg is number => kg !== undefined && kg >= 20 && kg <= 400;
export const heightOk = (cm: number | undefined): cm is number => cm !== undefined && cm >= 100 && cm <= 250;

/** The least calories Lift suggests: common guidance for eating without medical supervision. */
export const leastGoal = (gender: Gender | "") => (gender === "female" ? 1200 : 1500);

/** `raised`: the formula gave less than leastGoal, so `kcal` is that. */
export type WorkedOut = { resting?: number; kcal?: number; protein?: number; raised?: boolean };

/**
 * What can be worked out: protein needs only the weight. Calories need male or female,
 * an adult age, weight and height; without an activity level only the resting energy.
 */
export function workedOut(body: Body, activity: ActivityLevel | null, goal: GoalType, today: string): WorkedOut {
  const { gender, weight, height } = body;
  const out: WorkedOut = {};
  if (weightOk(weight)) out.protein = Math.round(PROTEIN_PER_KG * weight);
  const age = ageOn(body.birth_date, today);
  if ((gender !== "male" && gender !== "female") || age === undefined || age < MIN_AGE || age >= MAX_AGE || !weightOk(weight) || !heightOk(height)) return out;
  const resting = 10 * weight + 6.25 * height - 5 * age + (gender === "male" ? 5 : -161);
  out.resting = Math.round(resting);
  const factor = ACTIVITY.find((a) => a.key === activity)?.factor;
  if (factor) {
    const kcal = Math.round((resting * factor * (100 + goalPercent(goal))) / 100 / 10) * 10;
    out.kcal = Math.max(leastGoal(gender), kcal);
    if (kcal < out.kcal) out.raised = true;
  }
  return out;
}

/** The user's own goals, else the worked-out ones. Null when there is neither. */
export function dailyGoals(own: { kcal_goal: number | null; protein_goal: number | null; activity: ActivityLevel | null }, body: Body, goal: GoalType, today: string) {
  // Nothing is worked out before the user has said how active they are.
  const made = own.activity ? workedOut(body, own.activity, goal, today) : {};
  return { kcal: own.kcal_goal ?? made.kcal ?? null, protein: own.protein_goal ?? made.protein ?? null };
}

/**
 * Grams of total sugar a day: the reference value food labels use in Australia and New Zealand
 * (Food Standards Code 1.2.8-8). The lower limit people know (WHO, 10% of calories) is for added
 * and free sugars, and the foods only list total sugars, which count fruit and milk.
 */
export const SUGAR_LIMIT = 90;

export type OtherTargets = Partial<Record<"carbs" | "fat" | "fibre" | "sugar" | "sodium", number>>;

/**
 * The day's figures for what has no goal of its own: fat 30% of calories, carbs what is
 * left after protein and fat, sodium at most 2,000 mg, sugar at most SUGAR_LIMIT and fibre
 * 30 g (male) or 25 g (female). One with nothing to work from is left out.
 */
export function otherTargets({ kcal, protein }: { kcal: number | null; protein: number | null }, gender: Gender | ""): OtherTargets {
  const out: OtherTargets = { sodium: 2000, sugar: SUGAR_LIMIT };
  if (gender === "male" || gender === "female") out.fibre = gender === "male" ? 30 : 25;
  if (!kcal) return out;
  out.fat = Math.round((kcal * 0.3) / 9);
  if (protein !== null) out.carbs = Math.max(0, Math.round((kcal - protein * 4 - out.fat * 9) / 4));
  return out;
}
