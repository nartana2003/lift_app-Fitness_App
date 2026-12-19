// Data helpers for the history cards on Home (Lyfta-style feed).
import { applySet, bestsFromHistory, e1rm, emptyBests, mostRepsAtOrAbove, prsForNewSets, type AnyPrType, type Bests, type SetLike } from "./prs";
import { isCardioSet, pace } from "./cardio";

export type FeedWorkout = {
  id: string;
  started_at: string;
  exercises: { exercise_id: string; sets: SetLike[] }[];
};

/**
 * Records (PRs) per workout id. Replays history oldest first and scores each
 * exercise with prsForNewSets against the bests of every earlier workout, the
 * same rules the live workout uses (no records the first time an exercise is
 * logged). One record per PR type a set earns, like the personal_records rows.
 */
export function recordsByWorkout(workouts: FeedWorkout[]): Map<string, number> {
  const sorted = [...workouts].sort((a, b) => a.started_at.localeCompare(b.started_at));
  const bests = new Map<string, Bests>();
  const out = new Map<string, number>();
  for (const w of sorted) {
    let n = 0;
    for (const e of w.exercises) {
      const prior = bests.get(e.exercise_id) ?? emptyBests();
      const hadHistory = prior.weight > 0 || Object.keys(prior.repsAtWeight).length > 0;
      for (const prs of prsForNewSets(e.sets, prior, hadHistory)) n += prs.length;
      bests.set(e.exercise_id, {
        ...e.sets.reduce(applySet, prior),
        volume: Math.max(prior.volume, bestsFromHistory([e.sets]).volume),
      });
    }
    out.set(w.id, n);
  }
  return out;
}

/**
 * The records each set earned, by workout_exercises id: one PrType[] per set, in set order.
 * Same replay as recordsByWorkout, so the counts agree.
 */
export function recordsBySet(workouts: (FeedWorkout & { exercises: { id: string }[] })[]): Map<string, AnyPrType[][]> {
  const out = new Map<string, AnyPrType[][]>();
  for (const [id, sets] of recordGainsBySet(workouts)) out.set(id, sets.map((g) => g.map((x) => x.type)));
  return out;
}

/**
 * A record and how far it beat the old best: kg for weight, e1rm and volume, reps for reps,
 * seconds for duration, km for distance, seconds per km faster for pace.
 */
export type RecordGain = { type: AnyPrType; by: number };

/**
 * Like recordsBySet, plus the amount over the old best for each record. The old
 * best includes earlier sets of the same session, as in prsForNewSets.
 */
export function recordGainsBySet(workouts: (FeedWorkout & { exercises: { id: string }[] })[]): Map<string, RecordGain[][]> {
  const sorted = [...workouts].sort((a, b) => a.started_at.localeCompare(b.started_at));
  const bests = new Map<string, Bests>();
  const out = new Map<string, RecordGain[][]>();
  for (const w of sorted) {
    for (const e of w.exercises) {
      const prior = bests.get(e.exercise_id) ?? emptyBests();
      const hadHistory = prior.weight > 0 || Object.keys(prior.repsAtWeight).length > 0;
      const types = prsForNewSets(e.sets, prior, hadHistory);
      let b = prior;
      let vol = 0;
      out.set(
        e.id,
        e.sets.map((s, i) => {
          const cardio = !s.is_warmup && isCardioSet(s);
          const working = !s.is_warmup && !cardio && s.reps > 0;
          if (working) vol += s.reps * s.weight;
          const by: Record<AnyPrType, number> = {
            weight: s.weight - b.weight,
            reps: s.reps - (mostRepsAtOrAbove(b, s.weight) ?? 0),
            e1rm: e1rm(s.weight, s.reps, s.rir) - b.e1rm,
            volume: vol - b.volume,
            duration: (s.duration_sec ?? 0) - (b.duration ?? 0),
            distance: (s.distance_km ?? 0) - (b.distance ?? 0),
            pace: (b.pace ?? 0) - pace(s.duration_sec ?? 0, s.distance_km ?? 0),
          };
          if (working || cardio) b = applySet(b, s);
          // Two decimals drops float noise such as 20.2 - 20.1.
          return types[i].map((type) => ({ type, by: Math.round(by[type] * 100) / 100 }));
        }),
      );
      bests.set(e.exercise_id, {
        ...e.sets.reduce(applySet, prior),
        volume: Math.max(prior.volume, bestsFromHistory([e.sets]).volume),
      });
    }
  }
  return out;
}

/** "3 x Bench Press": working sets (all sets if every one is a warm-up) x name. */
export function exerciseCaption(sets: SetLike[], name: string): string {
  const working = sets.filter((s) => !s.is_warmup).length;
  return `${working || sets.length} x ${name}`;
}

export type Thumb = { kind: "image"; src: string } | { kind: "letter"; letter: string };

/** The exercise's first catalogue image, else the first letter of its name for a grey circle. */
export function exerciseThumb(imageUrls: string[] | undefined, name: string): Thumb {
  const src = imageUrls?.find((u) => u.trim());
  if (src) return { kind: "image", src };
  const letter = name.trim().match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "?";
  return { kind: "letter", letter };
}
