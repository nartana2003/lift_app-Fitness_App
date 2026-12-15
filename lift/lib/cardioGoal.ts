// Weekly cardio minutes goal on the Progress tab (pure helpers, no I/O).
import { isCardio, isCardioSet } from "./cardio";

/** WHO 2020: 150+ minutes of moderate activity a week. */
export const DEFAULT_CARDIO_MINUTES = 150;
export const MIN_CARDIO_MINUTES = 1;
export const MAX_CARDIO_MINUTES = 1500;

/**
 * Vigorous cardio: each minute counts as two moderate ones (WHO 2020).
 * Trail_Running_Walking is left out because it may be walking; Prowler_Sprint
 * is a sled push, not running.
 */
export const DOUBLE_IDS: readonly string[] = ["Jogging_Treadmill", "Running_Treadmill", "Rope_Jumping"];
const DOUBLE = new Set(DOUBLE_IDS);

type SetLite = { duration_sec?: number | null; distance_km?: number | null };
type WorkoutLite = { started_at: string; exercises: { exercise_id: string; sets: SetLite[] }[] };

/**
 * Cardio done in workouts started in [from, to): whole minutes, with running and
 * rope jumping counted double, and the plain km total (never doubled).
 */
export function cardioWeek(workouts: WorkoutLite[], from: Date, to: Date): { minutes: number; km: number } {
  let sec = 0;
  let km = 0;
  for (const w of workouts) {
    const t = Date.parse(w.started_at);
    if (t < from.getTime() || t >= to.getTime()) continue;
    for (const e of w.exercises) {
      // The user's own exercise counts by its logged time and distance too, so
      // deleting it later keeps the minutes (only cardio cards log time).
      const own = e.exercise_id.startsWith("custom-") && !isCardio(e.exercise_id);
      if (!own && !isCardio(e.exercise_id)) continue;
      const factor = DOUBLE.has(e.exercise_id) ? 2 : 1;
      for (const s of e.sets) {
        if (own && !isCardioSet(s)) continue;
        sec += Math.max(0, s.duration_sec ?? 0) * factor;
        km += Math.max(0, s.distance_km ?? 0);
      }
    }
  }
  return { minutes: Math.floor(sec / 60), km: Math.round(km * 100) / 100 };
}

/** A goal read from storage: a whole number in range, or the default. */
export function cleanCardioMinutes(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_CARDIO_MINUTES && v <= MAX_CARDIO_MINUTES ? v : DEFAULT_CARDIO_MINUTES;
}

/** Minutes typed in the edit field, or null when it is not a whole number in range. */
export function parseCardioMinutes(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= MIN_CARDIO_MINUTES && n <= MAX_CARDIO_MINUTES ? n : null;
}
