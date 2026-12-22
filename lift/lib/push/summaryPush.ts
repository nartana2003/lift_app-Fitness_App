/**
 * Pure, server-safe. When the "your summary is ready" pushes are due and what
 * they say. lib/push/reminderJob.ts sends them; the summaries themselves are
 * worked out on the device (lib/summary.ts).
 *
 * Weekly: Sunday 20:00. Monthly: the last day of the month, 20:00. Both in the
 * user's time zone (profiles.timezone).
 */
import type { WeekStart } from "../summary";
import { DEFAULT_WINDOW_MIN, localParts, safeTimeZone, shiftDate, zonedInstant } from "./schedule";

const SUMMARY_MINUTES = 20 * 60;

/** Seconds the push service keeps an undelivered summary: a phone that is off on Sunday evening gets it on Monday. */
export const SUMMARY_TTL_SEC = 24 * 60 * 60;

export type DueSummary = {
  kind: "week" | "month";
  /** A date in the period the summary screen should open. */
  date: string;
  /**
   * What the job claims in reminder_sends (due_at) to send it once. It is the
   * user's date at 20:00 written as UTC, so changing time zone that evening does
   * not send it again. The microseconds keep it apart from every gym reminder
   * (whole milliseconds) and the two summaries apart from each other.
   */
  claimAt: string;
  /** The period to look for workouts in: [from, to). */
  from: Date;
  to: Date;
};

/** The week start a device saved in profiles.reminders (lib/push/client.ts), Monday when there is none. */
export function savedWeekStart(reminders: unknown): WeekStart {
  return (reminders as { weekStart?: unknown } | null | undefined)?.weekStart === 0 ? 0 : 1;
}

/** The summaries due in the `windowMin` minutes after 20:00, like reminderDue. */
export function summariesDue(now: Date, timeZone: string, windowMin: number = DEFAULT_WINDOW_MIN, weekStart: WeekStart = 1): DueSummary[] {
  const tz = safeTimeZone(timeZone);
  const { date: today, weekday } = localParts(now, tz);
  const late = now.getTime() - zonedInstant(today, SUMMARY_MINUTES, tz);
  if (late < 0 || late >= windowMin * 60_000) return [];
  const midnight = (date: string) => new Date(zonedInstant(date, 0, tz));
  const tomorrow = shiftDate(today, 1);
  const out: DueSummary[] = [];
  // The week that ends this weekend: Monday to today, or last Sunday to yesterday. Saturday is in
  // both, so the link holds Saturday and opens the right week even if the saved setting is old.
  if (weekday === 0) {
    const [from, to] = weekStart === 0 ? [shiftDate(today, -7), today] : [shiftDate(today, -6), tomorrow];
    out.push({ kind: "week", date: shiftDate(today, -1), claimAt: `${today}T20:00:00.000001Z`, from: midnight(from), to: midnight(to) });
  }
  if (tomorrow.endsWith("-01")) out.push({ kind: "month", date: today, claimAt: `${today}T20:00:00.000002Z`, from: midnight(`${today.slice(0, 7)}-01`), to: midnight(tomorrow) });
  return out;
}

/** Notification shown by public/sw.js. */
export function summaryPayload({ kind, date }: Pick<DueSummary, "kind" | "date">) {
  return {
    title: "Lift",
    body: `Your ${kind === "week" ? "weekly" : "monthly"} summary is ready`,
    url: `/progress/summary?view=${kind}&date=${date}`,
    tag: `lift-summary-${kind}-${date}`,
    kind: "summary",
  };
}
