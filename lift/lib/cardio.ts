// Cardio logging: time and distance instead of weight and reps (pure helpers, no I/O).

/**
 * The catalogue exercises with category "cardio" (public/exercises.json). Their
 * workout card logs Time and Km. Kept here so the workout logic can tell without
 * loading the catalogue; a test checks it against the catalogue file.
 */
export const CARDIO_IDS: readonly string[] = [
  "Bicycling",
  "Bicycling_Stationary",
  "Elliptical_Trainer",
  "Jogging_Treadmill",
  "Prowler_Sprint",
  "Recumbent_Bike",
  "Rope_Jumping",
  "Rowing_Stationary",
  "Running_Treadmill",
  "Skating",
  "Stairmaster",
  "Step_Mill",
  "Trail_Running_Walking",
  "Walking_Treadmill",
];

const CARDIO = new Set(CARDIO_IDS);

/**
 * The user's own exercises saved as cardio. lib/offline/db.ts keeps it in step
 * with the custom_exercises table, so every isCardio caller sees them without
 * passing a category. Empty on the server.
 */
const CUSTOM_CARDIO = new Set<string>();

/** Mark one of the user's own exercises as cardio or not. */
export function markCustomCardio(exerciseId: string, cardio: boolean): void {
  if (cardio) CUSTOM_CARDIO.add(exerciseId);
  else CUSTOM_CARDIO.delete(exerciseId);
}

/** Replace the whole list (the custom_exercises rows with category "cardio"). */
export function resetCustomCardio(exerciseIds: Iterable<string>): void {
  CUSTOM_CARDIO.clear();
  for (const id of exerciseIds) CUSTOM_CARDIO.add(id);
}

/** Every cardio id: the catalogue's, then the user's own. */
export const cardioIds = (): string[] => [...CARDIO_IDS, ...CUSTOM_CARDIO];

/**
 * Logged as time and distance: a catalogue cardio exercise, or the user's own
 * exercise (id "custom-...") saved with category "cardio". A category given
 * here wins; without one the device's list above is used. Built-ins go by id
 * alone, so their category is never consulted.
 */
export const isCardio = (exerciseId: string, category?: string | null): boolean =>
  CARDIO.has(exerciseId) ||
  (exerciseId.startsWith("custom-") && (category != null ? category === "cardio" : CUSTOM_CARDIO.has(exerciseId)));

/** The routine target of a cardio exercise with no minutes saved. */
export const DEFAULT_CARDIO_MIN = 20;
export const MAX_CARDIO_MIN = 999;

// A cardio routine target is kept in the target_reps text as "20 min", with target_sets 1.
export const minutesText = (min: number): string => `${Math.min(MAX_CARDIO_MIN, Math.max(1, Math.round(min)))} min`;

/** Minutes in a saved or imported target ("20 min", "20 minutes", "600s"), or null ("8-12", "45s"). */
export function minutesOf(reps: string | null | undefined): number | null {
  const t = (reps ?? "").trim();
  const min = /^(\d{1,3}) ?min(?:s|utes?)?$/i.exec(t);
  if (min) return Number(min[1]) || null;
  const sec = /^(\d{2,4})s$/.exec(t);
  return sec && Number(sec[1]) >= 60 ? Math.min(MAX_CARDIO_MIN, Math.round(Number(sec[1]) / 60)) : null;
}

/** Minutes to show for a cardio target: older "3 x 8-12" entries get the default. */
export const cardioMinutes = (reps: string | null | undefined): number => minutesOf(reps) ?? DEFAULT_CARDIO_MIN;

/** A routine entry with a cardio target as one set of minutes. Strength entries are returned as they are. */
export function routineTarget<T extends { exercise_id: string; target_sets?: number; target_reps?: string }>(e: T): T {
  if (isCardio(e.exercise_id)) return { ...e, target_sets: 1, target_reps: minutesText(cardioMinutes(e.target_reps)) };
  return e;
}

/**
 * The entry with its exercise replaced. Cardio to cardio keeps the minutes and
 * strength to strength the sets and reps; across the two the new one starts
 * from its default.
 */
export function swapTarget<T extends { exercise_id: string; target_sets?: number; target_reps?: string }>(e: T, exerciseId: string): T {
  const next = { ...e, exercise_id: exerciseId };
  if (isCardio(e.exercise_id) && !isCardio(exerciseId)) return { ...next, target_sets: 3, target_reps: "8-12" };
  return routineTarget(next);
}

/** "20 min" for cardio, else sets x reps. */
export function targetLabel(exerciseId: string, sets: number, reps: string): string {
  const t = routineTarget({ exercise_id: exerciseId, target_sets: sets, target_reps: reps });
  return isCardio(exerciseId) ? t.target_reps : `${t.target_sets} x ${t.target_reps}`;
}

/** Longest time one set can hold (23:59:59): a stopwatch left running overnight stops here. */
export const MAX_DURATION_SEC = 86_399;
/** Longest distance one set can hold, in km. */
export const MAX_DISTANCE_KM = 1000;
/** Pace only counts for efforts of at least this many km. */
export const PACE_MIN_KM = 1;

export type CardioLike = { duration_sec?: number | null; distance_km?: number | null };

/** A set logged as time and/or distance (older cardio logged as kg and reps is not). */
export const isCardioSet = (s: CardioLike): boolean => (s.duration_sec ?? 0) > 0 || (s.distance_km ?? 0) > 0;

/** Seconds per km, or 0 when there is no time or the distance is under PACE_MIN_KM. */
export function pace(durationSec: number, km: number): number {
  return durationSec > 0 && km >= PACE_MIN_KM ? durationSec / km : 0;
}

/** Seconds shown by a stopwatch that reads 0 at `from` (epoch ms), capped at MAX_DURATION_SEC. */
export function elapsedSec(from: number, now: number): number {
  return Math.min(MAX_DURATION_SEC, Math.max(0, Math.floor((now - from) / 1000)));
}

/** "4:05", "20:00", "1:02:03". */
export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * Time typed by hand, in seconds, or null when it cannot be read. "20:00",
 * "1:02:03" and "45:30" use colons. Digits alone fill from the right like a
 * stopwatch keypad (which has no colon key): "2000" is 20:00, "130" is 1:30,
 * "45" is 0:45. "" is 0.
 */
export function parseDuration(text: string): number | null {
  const t = text.trim();
  if (t === "") return 0;
  let h: number, m: number, s: number;
  if (t.includes(":")) {
    if (!/^\d{1,3}(:\d{1,2}){1,2}$/.test(t)) return null;
    const parts = t.split(":").map(Number);
    [h, m, s] = parts.length === 3 ? parts : [0, parts[0], parts[1]];
    if (s > 59 || (parts.length === 3 && m > 59)) return null;
  } else {
    if (!/^\d{1,6}$/.test(t)) return null;
    // Keypad entry is forgiving: "90" is 90 seconds.
    const d = t.padStart(6, "0");
    [h, m, s] = [Number(d.slice(0, 2)), Number(d.slice(2, 4)), Number(d.slice(4, 6))];
  }
  const total = h * 3600 + m * 60 + s;
  return total <= MAX_DURATION_SEC ? total : null;
}

/** "6.2 km", "10 km", "0.75 km". */
export const fmtKm = (km: number): string => `${Math.round(km * 100) / 100} km`;

/** "5:30 /km". */
export const fmtPace = (secPerKm: number): string => `${fmtDuration(secPerKm)} /km`;

/** "20:00, 6.2 km", or just the part that was logged. */
export function cardioText(s: CardioLike): string {
  const parts: string[] = [];
  if ((s.duration_sec ?? 0) > 0) parts.push(fmtDuration(s.duration_sec!));
  if ((s.distance_km ?? 0) > 0) parts.push(fmtKm(s.distance_km!));
  return parts.join(", ");
}

/** Total time and distance of the cardio-logged sets ("20:00, 6.2 km"), or "" when there are none. */
export function cardioSummary(sets: CardioLike[]): string {
  const work = sets.filter(isCardioSet);
  return cardioText({
    duration_sec: work.reduce((a, s) => a + (s.duration_sec ?? 0), 0),
    distance_km: work.reduce((a, s) => a + (s.distance_km ?? 0), 0),
  });
}
