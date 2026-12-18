// Personal-record detection.
import { isCardioSet, pace } from "./cardio";

export type PrType = "weight" | "reps" | "e1rm" | "volume";
/** Cardio records: longest time, longest distance, best pace (efforts of 1 km or more). */
export type CardioPrType = "duration" | "distance" | "pace";
export type AnyPrType = PrType | CardioPrType;

export type SetLike = { reps: number; weight: number; rir?: number | null; is_warmup?: boolean; duration_sec?: number | null; distance_km?: number | null };

export type Bests = {
  weight: number; // heaviest weight lifted for >=1 rep
  e1rm: number; // best estimated 1RM
  volume: number; // best single-session volume for the exercise
  repsAtWeight: Record<string, number>; // weight -> most reps
  // Cardio sets (logged as time and distance). 0 = none logged yet.
  duration?: number; // longest time, seconds
  distance?: number; // longest distance, km
  pace?: number; // fastest pace, seconds per km
};

export const emptyBests = (): Bests => ({ weight: 0, e1rm: 0, volume: 0, repsAtWeight: {} });

/** Most effective reps the estimate counts: Epley overestimates past this. */
export const E1RM_MAX_REPS = 12;

/**
 * Epley estimated one-rep max. A logged RIR (reps left in the tank) counts as
 * extra reps; no RIR adds nothing. Effective reps are capped at E1RM_MAX_REPS.
 */
export function e1rm(weight: number, reps: number, rir?: number | null): number {
  if (reps <= 0 || weight <= 0) return 0;
  const eff = Math.min(E1RM_MAX_REPS, reps + (rir ?? 0));
  if (eff === 1) return weight;
  return Math.round(weight * (1 + eff / 30) * 10) / 10;
}

/** Bests with one cardio set added (the set must be a cardio set). */
function applyCardio(b: Bests, s: SetLike): Bests {
  const d = s.duration_sec ?? 0;
  const km = s.distance_km ?? 0;
  const p = pace(d, km);
  const out: Bests = { ...b };
  if (d > (b.duration ?? 0)) out.duration = d;
  if (km > (b.distance ?? 0)) out.distance = km;
  if (p > 0 && (!b.pace || p < b.pace)) out.pace = p;
  return out;
}

export function bestsFromHistory(sessions: SetLike[][]): Bests {
  let b = emptyBests();
  for (const sets of sessions) {
    let vol = 0;
    for (const s of sets) {
      if (s.is_warmup) continue;
      if (isCardioSet(s)) {
        b = applyCardio(b, s);
        continue;
      }
      if (s.reps <= 0) continue;
      vol += s.reps * s.weight;
      b.weight = Math.max(b.weight, s.weight);
      b.e1rm = Math.max(b.e1rm, e1rm(s.weight, s.reps, s.rir));
      const k = String(s.weight);
      b.repsAtWeight[k] = Math.max(b.repsAtWeight[k] ?? 0, s.reps);
    }
    b.volume = Math.max(b.volume, vol);
  }
  return b;
}

/**
 * Most reps done at `weight` or heavier, or undefined if nothing that heavy is
 * logged. More reps at a lighter weight is not a record: 20kg x 10 doesn't beat
 * 24kg x 12.
 */
export function mostRepsAtOrAbove(bests: Bests, weight: number): number | undefined {
  let most: number | undefined;
  for (const [w, reps] of Object.entries(bests.repsAtWeight)) {
    if (Number(w) >= weight) most = Math.max(most ?? 0, reps);
  }
  return most;
}

/** PRs set by one new set, given prior bests. Does not mutate. */
export function setPrs(set: SetLike, bests: Bests): PrType[] {
  if (set.is_warmup || set.reps <= 0 || set.weight <= 0) return [];
  const out: PrType[] = [];
  if (set.weight > bests.weight) out.push("weight");
  const prevReps = mostRepsAtOrAbove(bests, set.weight);
  if (prevReps !== undefined && set.reps > prevReps) out.push("reps");
  if (e1rm(set.weight, set.reps, set.rir) > bests.e1rm) out.push("e1rm");
  return out;
}

/**
 * Cardio PRs set by one new set. `bests` holds earlier workouts plus the sets
 * already done in this session; `baseline` only earlier workouts. A record
 * needs a baseline of its own kind from an earlier workout: the first session
 * with a time (or a distance, or a pace) only sets it. Does not mutate.
 */
export function cardioSetPrs(set: SetLike, bests: Bests, baseline: Bests = bests): CardioPrType[] {
  if (set.is_warmup || !isCardioSet(set)) return [];
  const d = set.duration_sec ?? 0;
  const km = set.distance_km ?? 0;
  const p = pace(d, km);
  const out: CardioPrType[] = [];
  if ((baseline.duration ?? 0) > 0 && d > (bests.duration ?? 0)) out.push("duration");
  if ((baseline.distance ?? 0) > 0 && km > (bests.distance ?? 0)) out.push("distance");
  if ((baseline.pace ?? 0) > 0 && p > 0 && p < bests.pace!) out.push("pace");
  return out;
}

/** True when this session's volume beats the best previous session. */
export function isVolumePr(sessionSets: SetLike[], bests: Bests): boolean {
  const vol = sessionSets.filter((s) => !s.is_warmup).reduce((a, s) => a + s.reps * s.weight, 0);
  return bests.volume > 0 && vol > bests.volume;
}

export function applySet(bests: Bests, set: SetLike): Bests {
  if (set.is_warmup) return bests;
  if (isCardioSet(set)) return applyCardio(bests, set);
  if (set.reps <= 0) return bests;
  const k = String(set.weight);
  return {
    ...bests,
    weight: Math.max(bests.weight, set.weight),
    e1rm: Math.max(bests.e1rm, e1rm(set.weight, set.reps, set.rir)),
    repsAtWeight: { ...bests.repsAtWeight, [k]: Math.max(bests.repsAtWeight[k] ?? 0, set.reps) },
  };
}

export const PR_LABEL: Record<PrType, string> = {
  weight: "Heaviest weight",
  reps: "Most reps at this weight",
  e1rm: "Best est. 1RM",
  volume: "Best session volume",
};

export const CARDIO_PR_LABEL: Record<CardioPrType, string> = {
  duration: "Longest time",
  distance: "Longest distance",
  pace: "Best pace",
};

/** Label of any record type, strength or cardio. */
export const prLabel = (t: AnyPrType): string => (t in PR_LABEL ? PR_LABEL[t as PrType] : CARDIO_PR_LABEL[t as CardioPrType]);

/**
 * PRs for sets added all at once (quick log), as if each were ticked in
 * order on a fresh exercise card: each set is checked against `bests` plus the
 * sets before it, and the session volume PR goes to the first set that beats
 * the best previous session. Mirrors toggleSetDone in lib/workout.ts, so no
 * celebration when `hadHistory` is false (first time logging the exercise).
 * Cardio sets (time and distance) get cardio records (cardioSetPrs), which
 * need a baseline of their own kind in `bests`, whatever `hadHistory` says.
 * One entry per input set; does not mutate.
 */
export function prsForNewSets(sets: SetLike[], bests: Bests, hadHistory: boolean): AnyPrType[][] {
  let b = bests;
  let volumeGiven = false;
  const done: SetLike[] = [];
  return sets.map((s) => {
    let prs: AnyPrType[] = [];
    if (!s.is_warmup && isCardioSet(s)) {
      prs = cardioSetPrs(s, b, bests);
      b = applySet(b, s);
    } else if (!s.is_warmup && s.reps > 0) {
      prs = hadHistory ? setPrs(s, b) : [];
      done.push(s);
      if (hadHistory && !volumeGiven && isVolumePr(done, b)) {
        prs.push("volume");
        volumeGiven = true;
      }
      b = applySet(b, s);
    }
    return prs;
  });
}
