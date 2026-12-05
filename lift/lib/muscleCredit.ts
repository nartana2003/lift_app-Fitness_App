// How a set counts toward each muscle: full credit for the exercise's primary
// muscles, half a set for each secondary muscle. Pure and server-safe; shared by
// Progress, weekly goals, catch-up and the "behind" nudge so they all agree.

/** Share of a set credited to each secondary muscle. */
export const SECONDARY_SET_CREDIT = 0.5;

/** An exercise's muscles. A plain list is primary muscles only. */
export type CreditMuscles = readonly string[] | { muscle_groups: readonly string[]; secondary_groups?: readonly string[] };

/**
 * Adds `sets` sets of an exercise into `into`: 1 per set for each primary muscle,
 * SECONDARY_SET_CREDIT per set for each secondary muscle that is not also primary.
 */
export function creditSets(into: Record<string, number>, muscles: CreditMuscles | undefined, sets = 1): Record<string, number> {
  if (!muscles) return into;
  const primary = "muscle_groups" in muscles ? muscles.muscle_groups : (muscles as readonly string[]);
  const secondary = "muscle_groups" in muscles ? (muscles.secondary_groups ?? []) : [];
  for (const m of primary) into[m] = (into[m] ?? 0) + sets;
  for (const m of new Set(secondary)) if (!primary.includes(m)) into[m] = (into[m] ?? 0) + sets * SECONDARY_SET_CREDIT;
  return into;
}

/** A set count for display: at most one decimal, no trailing ".0" (3.5, 4). */
export function fmtSets(n: number): string {
  return String(Math.round(n * 10) / 10);
}
