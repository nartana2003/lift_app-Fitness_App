// The weekly and monthly summaries on Progress (app/(tabs)/progress/summary). Pure, no I/O.
// Everything is worked out from the logged workouts and today's weekly targets.
import { isCardioSet } from "./cardio";
import { weekRange } from "./muscleHistory";
import { muscleTotals, type MuscleTotal } from "./muscleSplit";
import { SMALL_MUSCLES } from "./muscles";
import type { CreditMuscles } from "./muscleCredit";
import type { LoggedSession } from "./overload";
import { typical } from "./overload";
import { detectPlateau, type Plateau } from "./plateau";
import { dayKey, exerciseSeries, periodStats, type WorkoutLite } from "./progress";
import { bestsFromHistory, mostRepsAtOrAbove } from "./prs";
import { addDays, addMonths, compare, goalProgress, startOfMonth, startOfWeek } from "./stats";

export type SummaryKind = "week" | "month";
export type WeekStart = 0 | 1;
type MuscleOf = (exerciseId: string) => CreditMuscles | undefined;

// ---------- periods ----------

export const periodStart = (kind: SummaryKind, d: Date, weekStart: WeekStart): Date =>
  kind === "week" ? startOfWeek(d, weekStart) : startOfMonth(d);

/** The start of the period `n` weeks or months after the one starting at `start`. */
export const shiftPeriod = (kind: SummaryKind, start: Date, n: number): Date =>
  kind === "week" ? addDays(start, 7 * n) : addMonths(start, n);

export const inPeriod = (w: { started_at: string }, from: Date, to: Date): boolean => {
  const t = Date.parse(w.started_at);
  return t >= from.getTime() && t < to.getTime();
};

/** When the first workout was done, or null when there is none. */
export const firstWorkout = (workouts: { started_at: string }[]): Date | null =>
  workouts.length ? new Date(Math.min(...workouts.map((w) => Date.parse(w.started_at)))) : null;

/**
 * The period to open first: the last finished one. The current one instead on its
 * last day, or when nothing was logged in the last finished one.
 */
export function defaultPeriod(kind: SummaryKind, workouts: { started_at: string }[], weekStart: WeekStart, now: Date): Date {
  const cur = periodStart(kind, now, weekStart);
  const prev = shiftPeriod(kind, cur, -1);
  const lastDay = dayKey(addDays(shiftPeriod(kind, cur, 1), -1)) === dayKey(now);
  if (lastDay && workouts.some((w) => inPeriod(w, cur, shiftPeriod(kind, cur, 1)))) return cur;
  return workouts.some((w) => inPeriod(w, prev, cur)) ? prev : cur;
}

/** The period holding a "YYYY-MM-DD" date from the address, or null when it is not a date or is in the future. */
export function parsePeriod(kind: SummaryKind, date: string | null, weekStart: WeekStart, now: Date): Date | null {
  const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (dayKey(d) !== date) return null;
  const start = periodStart(kind, d, weekStart);
  return start.getTime() <= now.getTime() ? start : null;
}

const monthName = (d: Date) => d.toLocaleDateString("en-GB", { month: "long" });

/** "14-20 Dec 2026" or "December 2026". */
export function periodLabel(kind: SummaryKind, start: Date): string {
  if (kind === "month") return `${monthName(start)} ${start.getFullYear()}`;
  const end = addDays(start, 6);
  return `${weekRange(start, end)} ${end.getFullYear()}`;
}

/** Finished periods with a workout and the current one if it has any, newest first. */
export function pastPeriods(kind: SummaryKind, workouts: { started_at: string }[], weekStart: WeekStart): Date[] {
  const starts = new Set(workouts.map((w) => periodStart(kind, new Date(w.started_at), weekStart).getTime()));
  return [...starts].sort((a, b) => b - a).map((t) => new Date(t));
}

// ---------- totals against the period before ----------

/**
 * Workouts, time and volume against the period before. A period still running is
 * compared with the same stretch of the one before, so it does not look low.
 * `first`: nothing was logged before this period, so there is nothing to compare.
 */
export function periodChange(workouts: WorkoutLite[], kind: SummaryKind, start: Date, now: Date) {
  const end = shiftPeriod(kind, start, 1);
  const prev = shiftPeriod(kind, start, -1);
  const current = now.getTime() < end.getTime();
  const prevEnd = current ? new Date(Math.min(start.getTime(), prev.getTime() + (now.getTime() - start.getTime()))) : start;
  const none = () => undefined;
  const cmp = compare(periodStats(workouts, start, end, none), periodStats(workouts, prev, prevEnd, none));
  const before = kind === "month" ? monthName(prev) : "last week";
  const first = firstWorkout(workouts);
  return {
    ...cmp,
    first: !first || first.getTime() >= start.getTime(),
    caption: current ? `Compared with this point ${kind === "month" ? `in ${before}` : before}` : `Compared with ${kind === "month" ? before : "the week before"}`,
  };
}

// ---------- wins ----------

export type Win = {
  exerciseId: string;
  /** Better than everything before; false: only better than last time. */
  record: boolean;
  type: "weight" | "reps" | "volume";
  /** kg for weight and volume, reps for reps. */
  by: number;
};

/** Each lift's sessions, oldest first, with only its working strength sets. An exercise done twice in a workout counts once. */
function liftSessions(workouts: WorkoutLite[]): Map<string, LoggedSession[]> {
  const out = new Map<string, LoggedSession[]>();
  const sorted = [...workouts].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  for (const w of sorted) {
    const own = new Map<string, LoggedSession>();
    for (const e of w.exercises) {
      const sets = e.sets.filter((s) => !s.is_warmup && !isCardioSet(s) && s.reps > 0);
      if (!sets.length) continue;
      const s = own.get(e.exercise_id) ?? { date: w.started_at, sets: [] };
      s.sets.push(...sets);
      own.set(e.exercise_id, s);
    }
    for (const [id, s] of own) out.set(id, [...(out.get(id) ?? []), s]);
  }
  return out;
}

/** The heaviest working weight of a session and the most reps done with it. */
function topSet(s: LoggedSession) {
  const weight = Math.max(...s.sets.map((x) => x.weight));
  return { weight, reps: Math.max(...s.sets.filter((x) => x.weight === weight).map((x) => x.reps)) };
}

function recordOver(before: LoggedSession[], now: LoggedSession[]): Pick<Win, "type" | "by"> | null {
  const old = bestsFromHistory(before.map((s) => s.sets));
  const best = bestsFromHistory(now.map((s) => s.sets));
  if (best.weight > old.weight) return { type: "weight", by: best.weight - old.weight };
  // More reps than ever at that weight or heavier (lib/prs.ts); a lift without weight is judged by its reps.
  const reps = Object.entries(best.repsAtWeight)
    .map(([w, r]) => ({ w: Number(w), by: r - (mostRepsAtOrAbove(old, Number(w)) ?? r) }))
    .filter((x) => x.by > 0 && (x.w > 0 || old.weight === 0))
    .sort((a, b) => b.w - a.w)[0];
  if (reps) return { type: "reps", by: reps.by };
  if (old.volume > 0 && best.volume > old.volume) return { type: "volume", by: best.volume - old.volume };
  return null;
}

function upOn(last: LoggedSession, now: LoggedSession): Pick<Win, "type" | "by"> | null {
  const a = topSet(last);
  const b = topSet(now);
  if (b.weight > a.weight) return { type: "weight", by: b.weight - a.weight };
  if (b.weight === a.weight && b.reps > a.reps) return { type: "reps", by: b.reps - a.reps };
  return null;
}

const TYPE_ORDER: Win["type"][] = ["weight", "reps", "volume"];

/**
 * One line per lift that went up in [from, to): a record (against everything before
 * the period), else better in its latest session than last time before the period.
 * A lift first done in the period is measured against its first session. Records
 * first, then weight, reps and session volume, biggest first. Cardio is left out.
 */
export function periodWins(workouts: WorkoutLite[], from: Date, to: Date): Win[] {
  const out: Win[] = [];
  for (const [exerciseId, sessions] of liftSessions(workouts)) {
    const t = (s: LoggedSession) => Date.parse(s.date);
    let before = sessions.filter((s) => t(s) < from.getTime());
    let inside = sessions.filter((s) => t(s) >= from.getTime() && t(s) < to.getTime());
    if (!before.length) [before, inside] = [inside.slice(0, 1), inside.slice(1)];
    if (!before.length || !inside.length) continue;
    const record = recordOver(before, inside);
    const win = record ?? upOn(before[before.length - 1], inside[inside.length - 1]);
    if (win) out.push({ exerciseId, record: !!record, type: win.type, by: Math.round(win.by * 100) / 100 });
  }
  return out.sort(
    (a, b) => Number(b.record) - Number(a.record) || TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.by - a.by,
  );
}

// ---------- muscles against their weekly targets ----------

/** Credited sets per muscle of the week starting at `start`, worked out once per week. */
function weekSets(workouts: WorkoutLite[], weekStart: WeekStart, muscleOf: MuscleOf) {
  const byWeek = new Map<number, WorkoutLite[]>();
  for (const w of workouts) {
    const k = startOfWeek(new Date(w.started_at), weekStart).getTime();
    byWeek.set(k, [...(byWeek.get(k) ?? []), w]);
  }
  const done = new Map<number, Record<string, number>>();
  return (start: Date): Record<string, number> => {
    const k = start.getTime();
    if (!done.has(k)) done.set(k, periodStats(byWeek.get(k) ?? [], start, addDays(start, 7), muscleOf).sets_by_muscle);
    return done.get(k)!;
  };
}

const isSmall = (m: string) => (SMALL_MUSCLES as readonly string[]).includes(m);

/** Muscles in the order to show them: big ones first, then the most sets short (goalProgress order). */
const bigFirst = <T extends { muscle: string }>(rows: T[]) => [...rows].sort((a, b) => Number(isSmall(a.muscle)) - Number(isSmall(b.muscle)));

export type WeekMuscle = {
  muscle: string;
  done: number;
  target: number;
  /** Weeks in a row under target up to this one, not counting weeks before the first workout. 0 when it was hit. */
  streak: number;
};

/** The week's muscles, split into the ones under their target and the ones that reached it. */
export function weekMuscles(
  workouts: WorkoutLite[],
  start: Date,
  weekStart: WeekStart,
  muscleOf: MuscleOf,
  targets: Record<string, number>,
): { missed: WeekMuscle[]; hit: WeekMuscle[] } {
  const setsOf = weekSets(workouts, weekStart, muscleOf);
  const first = firstWorkout(workouts);
  const firstWeek = first ? startOfWeek(first, weekStart) : start;
  const rows = bigFirst(goalProgress(setsOf(start), targets)).map(({ muscle, done, target }) => {
    let streak = 0;
    for (let s = start; s.getTime() >= firstWeek.getTime() && (setsOf(s)[muscle] ?? 0) < target; s = addDays(s, -7)) streak++;
    return { muscle, done, target, streak };
  });
  return { missed: rows.filter((r) => r.done < r.target), hit: rows.filter((r) => r.done >= r.target) };
}

export type MonthMuscle = { muscle: string; avg: number; target: number; hit: number };

/**
 * Average sets a week and weeks on target over the month's finished weeks. A week
 * belongs to the month most of its days fall in; weeks before the first workout do
 * not count. Muscles under target come first.
 */
export function monthMuscles(
  workouts: WorkoutLite[],
  month: Date,
  weekStart: WeekStart,
  muscleOf: MuscleOf,
  targets: Record<string, number>,
  now: Date,
): { weeks: number; rows: MonthMuscle[] } {
  const setsOf = weekSets(workouts, weekStart, muscleOf);
  const first = firstWorkout(workouts);
  const end = addMonths(month, 1);
  const weeks: Record<string, number>[] = [];
  for (let s = startOfWeek(month, weekStart); addDays(s, 3).getTime() < end.getTime(); s = addDays(s, 7)) {
    const mine = addDays(s, 3).getTime() >= month.getTime();
    const over = addDays(s, 7).getTime() <= now.getTime();
    if (mine && over && first && addDays(s, 7).getTime() > first.getTime()) weeks.push(setsOf(s));
  }
  if (!weeks.length) return { weeks: 0, rows: [] };
  const avg: Record<string, number> = {};
  for (const m of Object.keys(targets)) avg[m] = weeks.reduce((n, w) => n + (w[m] ?? 0), 0) / weeks.length;
  const rows = bigFirst(goalProgress(avg, targets)).map(({ muscle, done, target }) => ({
    muscle,
    avg: done,
    target,
    hit: weeks.filter((w) => (w[muscle] ?? 0) >= target).length,
  }));
  return { weeks: weeks.length, rows: [...rows.filter((r) => r.avg < r.target), ...rows.filter((r) => r.avg >= r.target)] };
}

/** Sets for "6.3 of 11": one decimal, rounded down so a muscle just short never reads as on target. */
export const setsDone = (n: number): string => String(Math.floor(n * 10 + 1e-6) / 10);

// ---------- muscles trained ----------

/** Volume and sets per muscle in [from, to), most volume first; `primary` is false for muscles only worked as a second one. */
export function musclesTrained(workouts: WorkoutLite[], from: Date, to: Date, muscleOf: MuscleOf): MuscleTotal[] {
  return muscleTotals(
    workouts
      .filter((w) => inPeriod(w, from, to))
      .flatMap((w) => w.exercises.map((e) => ({ name: e.exercise_id, muscles: muscleOf(e.exercise_id), sets: e.sets.filter((s) => !isCardioSet(s)) }))),
  );
}

// ---------- stalled lifts ----------

export type StalledLift = {
  plateau: Plateau;
  /** Heaviest weight of the latest session and its typical reps there. */
  weight: number;
  reps: number;
  /** The last sessions' scores, oldest first, for the small line. */
  trend: number[];
  /** The last 3 sessions, oldest first: what the workout's suggestion reads. */
  recent: LoggedSession[];
};

/** The stalled lifts as they stood at `at` (the app's rule, lib/plateau.ts), longest stall first. Later workouts are not looked at. */
export function stalledLifts(workouts: WorkoutLite[], at: Date): StalledLift[] {
  const out: StalledLift[] = [];
  for (const [id, sessions] of liftSessions(workouts.filter((w) => Date.parse(w.started_at) < at.getTime()))) {
    const plateau = detectPlateau(id, sessions, { now: at });
    if (!plateau) continue;
    const last = sessions[sessions.length - 1];
    const { weight } = topSet(last);
    out.push({
      plateau,
      weight,
      reps: typical(last.sets.filter((s) => s.weight === weight).map((s) => s.reps)),
      trend: exerciseSeries(sessions.slice(-8).map((s) => ({ workout: { started_at: s.date }, sets: s.sets })), plateau.reps ? "reps" : "e1rm").map((p) => p.value),
      recent: sessions.slice(-3),
    });
  }
  return out.sort((a, b) => b.plateau.weeks - a.plateau.weeks);
}
