// Weekly cardio minutes goal on the Progress tab (pure helpers, no I/O).
import { isCardio, isCardioSet } from "./cardio";
import { weekRange } from "./muscleHistory";
import { addDays, startOfWeek } from "./stats";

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

export type CardioWeek = {
  /** First day of the week (the app's week start). */
  start: Date;
  /** Last day of the week. */
  end: Date;
  /** "14-20 Dec", or "28 Dec - 3 Jan" across months. */
  range: string;
  /** Cardio minutes, running and rope jumping counted double. */
  minutes: number;
  km: number;
  current: boolean;
  /** Minutes reached the goal. */
  met: boolean;
};

export type CardioHistory = {
  /** Oldest first, ending with the current week. */
  weeks: CardioWeek[];
  /** Completed weeks (not the current one) that reached the goal. */
  hit: number;
  /** Completed weeks in the range. */
  past: number;
  /** Minutes this week. */
  thisWeek: number;
  /** Km this week. */
  thisWeekKm: number;
};

/** The last `weeks` weeks (the current one included) of cardio minutes against `goal`. The current week is still going, so "hit" and "past" leave it out. */
export function cardioHistory(workouts: WorkoutLite[], goal: number, weeks: number, weekStart: 0 | 1, now = new Date()): CardioHistory {
  const thisWeek = startOfWeek(now, weekStart);
  const out: CardioWeek[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = addDays(thisWeek, -7 * i);
    const end = addDays(start, 6);
    const { minutes, km } = cardioWeek(workouts, start, addDays(start, 7));
    out.push({ start, end, range: weekRange(start, end), minutes, km, current: i === 0, met: minutes >= goal });
  }
  const done = out.filter((w) => !w.current);
  const last = out[out.length - 1];
  return { weeks: out, hit: done.filter((w) => w.met).length, past: done.length, thisWeek: last?.minutes ?? 0, thisWeekKm: last?.km ?? 0 };
}
