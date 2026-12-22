// Keeps the workout suggestion (lib/overload.ts) and the Stalled lifts card
// (lib/plateau.ts) from telling the user two different things. Pure, no I/O.
import type { LoggedSession, Suggestion } from "./overload";
import { FATIGUE_ADVICE, type Plateau } from "./plateau";

/** Meta key: ids of the lifts the user hid on the Stalled lifts card. */
export const PLATEAU_DISMISSED_KEY = "plateau_dismissed";

/** From this many weeks on, the workout shows the stall advice instead of repeating the weight. */
export const STALL_WEEKS = 4;
/** An applied fix gets this long to work before the workout mentions the stall again. */
const FIX_DAYS = 28;

/**
 * Which side both screens show. True: the suggestion moves the weight away from
 * last session's top weight (or starts lighter after time off), so the card
 * shows the suggestion's reason. False: the stall advice stands. A lift judged
 * by reps keeps the stall advice, except after time off while the stall is too
 * short for the workout to show it.
 */
export function followsWorkout(p: Plateau, s: Suggestion | null, sessions: LoggedSession[]): boolean {
  if (!s) return false;
  if (p.reps) return !!s.timeOff && p.weeks < STALL_WEEKS;
  const worked = sessions
    .map((x) => ({ date: x.date, sets: x.sets.filter((y) => !y.is_warmup && y.reps > 0) }))
    .filter((x) => x.sets.length > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const last = worked[worked.length - 1];
  return !!last && (!!s.timeOff || s.weight !== Math.max(...last.sets.map((x) => x.weight)));
}

/** True when a fix for the lift was applied in the last 4 weeks or is still running (`applied`: the plateau_fix_applied map). */
export function fixInProgress(applied: unknown, exerciseId: string, now: Date): boolean {
  if (typeof applied !== "object" || applied === null || !Object.hasOwn(applied, exerciseId)) return false;
  const rec = (applied as Record<string, { applied_at?: unknown; until?: unknown } | null>)[exerciseId];
  const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
  return time(rec?.until) > now.getTime() || now.getTime() - time(rec?.applied_at) < FIX_DAYS * 864e5;
}

/** Whether the workout's suggestion box shows the stall advice instead of its target. */
export function workoutShowsStall(p: Plateau | null, s: Suggestion | null, sessions: LoggedSession[]): p is Plateau {
  return !!p && !!s && (p.weeks >= STALL_WEEKS || p.advice === FATIGUE_ADVICE) && !followsWorkout(p, s, sessions);
}

/**
 * The rep target for a lift, on both screens: its target in the running workout
 * (`own`), else the one from the routine of its last session, else from the
 * newest routine that has it. Undefined (the default range) when there is none.
 */
export function repTargetFor(
  own: string | undefined,
  routines: readonly { id: string; exercises: readonly { exercise_id: string; target_reps: string }[] }[],
  exerciseId: string,
  lastRoutineId: string | null | undefined,
): string | undefined {
  if (own) return own;
  const having = routines.filter((r) => r.exercises.some((e) => e.exercise_id === exerciseId));
  const routine = having.find((r) => r.id === lastRoutineId) ?? having[0];
  return routine?.exercises.find((e) => e.exercise_id === exerciseId)?.target_reps;
}
