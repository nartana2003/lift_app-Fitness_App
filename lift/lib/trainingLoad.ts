// Weekly set load per muscle, used to hold the weight when a muscle has had an unusually busy week.

import { periodStats, type WorkoutLite } from "./progress";
import type { CreditMuscles } from "./muscleCredit";
import { addDays, startOfWeek } from "./stats";

/** This week counts as high when it reaches this multiple of the muscle's usual week... */
export const HIGH_LOAD_RATIO = 1.5;
/** ...and the usual week is at least this many sets (avoids noise at tiny numbers). */
export const MIN_BASELINE_SETS = 4;
/** The usual week is the average of the previous BASELINE_WEEKS full weeks, counting only weeks with a workout. */
export const BASELINE_WEEKS = 4;
/** At least this many of those weeks must have a workout, else there is no usual week. */
export const MIN_TRAINED_WEEKS = 2;

export type MuscleLoad = Record<string, { thisWeek: number; baseline: number }>;

/**
 * Sets per muscle this week (start of week to now) against the usual week, from finished
 * workouts only (primary muscle 1 set, secondary 0.5, as in weekly goals). Empty when fewer
 * than MIN_TRAINED_WEEKS of the previous BASELINE_WEEKS weeks had a workout.
 */
export function weeklyLoad(
  workouts: WorkoutLite[],
  muscleOf: (exerciseId: string) => CreditMuscles | undefined,
  weekStart: 0 | 1 = 1,
  now: Date = new Date(),
): MuscleLoad {
  const finished = workouts.filter((w) => w.ended_at);
  const from = startOfWeek(now, weekStart);
  const thisWeek = periodStats(finished, from, new Date(now.getTime() + 1), muscleOf).sets_by_muscle;

  const weeks = Array.from({ length: BASELINE_WEEKS }, (_, i) => {
    const a = addDays(from, -7 * (i + 1));
    return periodStats(finished, a, addDays(a, 7), muscleOf);
  }).filter((w) => w.sessions > 0);
  if (weeks.length < MIN_TRAINED_WEEKS) return {};

  const muscles = new Set([...Object.keys(thisWeek), ...weeks.flatMap((w) => Object.keys(w.sets_by_muscle))]);
  const load: MuscleLoad = {};
  for (const m of muscles) {
    const baseline = weeks.reduce((a, w) => a + (w.sets_by_muscle[m] ?? 0), 0) / weeks.length;
    load[m] = { thisWeek: thisWeek[m] ?? 0, baseline };
  }
  return load;
}

/** The exercise's primary muscle with the busiest week (highest ratio to its usual week), or null when none is high. */
export function highLoadMuscle(load: MuscleLoad | undefined, muscles: readonly string[] | undefined): string | null {
  let best: string | null = null;
  let bestRatio = 0;
  for (const m of muscles ?? []) {
    const l = load?.[m];
    if (!l || l.baseline < MIN_BASELINE_SETS) continue;
    const ratio = l.thisWeek / l.baseline;
    if (ratio >= HIGH_LOAD_RATIO && ratio > bestRatio) {
      best = m;
      bestRatio = ratio;
    }
  }
  return best;
}
