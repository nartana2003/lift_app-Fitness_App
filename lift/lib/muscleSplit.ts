// Per-muscle totals for one workout, for the muscle split bars and the muscle overview web chart.
import { creditSets, type CreditMuscles } from "./muscleCredit";
import type { SetLike } from "./prs";

export type MuscleTotal = {
  muscle: string;
  /** Primary for at least one exercise in the workout; otherwise only worked as a secondary muscle. */
  primary: boolean;
  /** Working sets, credited like Progress: 1 per set as primary, half a set as secondary. */
  sets: number;
  /** Working-set volume (reps x kg), credited the same way. 0 for bodyweight work. */
  volume: number;
  /** Names of the exercises that worked it, in workout order. */
  exercises: string[];
};

/** Muscles worked by the working sets of a workout, most volume first (then most sets, then name). */
export function muscleTotals(exercises: { name: string; muscles: CreditMuscles | undefined; sets: SetLike[] }[]): MuscleTotal[] {
  const sets: Record<string, number> = {};
  const volume: Record<string, number> = {};
  const primary = new Set<string>();
  const names = new Map<string, string[]>();
  for (const e of exercises) {
    const work = e.sets.filter((s) => !s.is_warmup);
    if (!e.muscles || work.length === 0) continue;
    creditSets(sets, e.muscles, work.length);
    creditSets(volume, e.muscles, work.reduce((a, s) => a + s.reps * s.weight, 0));
    for (const m of "muscle_groups" in e.muscles ? e.muscles.muscle_groups : (e.muscles as readonly string[])) primary.add(m);
    for (const m of Object.keys(creditSets({}, e.muscles))) {
      const list = names.get(m) ?? [];
      if (!list.includes(e.name)) list.push(e.name);
      names.set(m, list);
    }
  }
  return Object.keys(sets)
    .map((m) => ({ muscle: m, primary: primary.has(m), sets: sets[m], volume: volume[m], exercises: names.get(m)! }))
    .sort((a, b) => b.volume - a.volume || b.sets - a.sets || a.muscle.localeCompare(b.muscle));
}
