// Sets per week for one muscle against its weekly goal (the Weekly goals card sheet). Pure.
import type { CreditMuscles } from "./muscleCredit";
import { periodStats, type WorkoutLite } from "./progress";
import { addDays, startOfWeek } from "./stats";

export type MuscleWeek = {
  /** First day of the week (the app's week start). */
  start: Date;
  /** Last day of the week. */
  end: Date;
  /** "14-20 Dec", or "28 Dec - 3 Jan" across months. */
  range: string;
  /** Credited sets done (a secondary muscle counts half a set). */
  sets: number;
  /** Sets still planned for the week: only ever set on the current week. */
  planned: number;
  current: boolean;
  /** Done sets reached the goal; never with a goal of zero. */
  met: boolean;
};

export type MuscleHistory = {
  /** Oldest first, ending with the current week. */
  weeks: MuscleWeek[];
  /** Completed weeks (not the current one) that reached the goal. */
  hit: number;
  /** Completed weeks in the range. */
  past: number;
  /** Average sets per completed week; 0 when there are none. */
  avg: number;
  /** Sets done this week. */
  thisWeek: number;
  /** Sets still planned this week. */
  thisWeekPlanned: number;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14 Dec", or just "14". Fixed month names, so the label does not change with the device's locale data. */
export const dayMonth = (d: Date, month = true) => (month ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : String(d.getDate()));

/** The week's first and last day as one label: "14-20 Dec", or "28 Dec - 3 Jan" when it spans two months. */
export function weekRange(start: Date, end: Date): string {
  return start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()
    ? `${dayMonth(start, false)}-${dayMonth(end)}`
    : `${dayMonth(start)} - ${dayMonth(end)}`;
}

/**
 * The last `weeks` weeks (the current one included) of one muscle's credited sets against `target`,
 * with the summary numbers. Completed weeks drive "weeks hit" and the average; the current week is
 * still going, so it shows its done sets plus `planned` and is left out of both.
 */
export function muscleHistory(
  workouts: WorkoutLite[],
  muscle: string,
  target: number,
  weeks: number,
  weekStart: 0 | 1,
  muscleOf: (exerciseId: string) => CreditMuscles | undefined,
  planned = 0,
  now = new Date(),
): MuscleHistory {
  const thisWeek = startOfWeek(now, weekStart);
  const out: MuscleWeek[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = addDays(thisWeek, -7 * i);
    const end = addDays(start, 6);
    const sets = periodStats(workouts, start, addDays(start, 7), muscleOf).sets_by_muscle[muscle] ?? 0;
    const current = i === 0;
    out.push({ start, end, range: weekRange(start, end), sets, planned: current ? Math.max(0, planned) : 0, current, met: target > 0 && sets >= target });
  }
  const done = out.filter((w) => !w.current);
  const last = out[out.length - 1];
  return {
    weeks: out,
    hit: done.filter((w) => w.met).length,
    past: done.length,
    avg: done.length ? done.reduce((n, w) => n + w.sets, 0) / done.length : 0,
    thisWeek: last?.sets ?? 0,
    thisWeekPlanned: last?.planned ?? 0,
  };
}
