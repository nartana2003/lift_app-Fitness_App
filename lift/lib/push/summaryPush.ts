/**
 * Pure, server-safe. When the "your summary is ready" pushes are due and what
 * they say. lib/push/reminderJob.ts sends them; the summaries themselves are
 * worked out on the device (lib/summary.ts).
 *
 * Weekly: Sunday 20:00. Monthly: the last day of the month, 20:00. Both in the
 * user's time zone (profiles.timezone).
 */
import { localParts, safeTimeZone, shiftDate, zonedInstant } from "./schedule";

const SUMMARY_MINUTES = 20 * 60;

/**
 * How long after 20:00 a summary may still be sent, so a missed or failed hourly
 * run is made up by the next one. Needs the push_sends record to send only once.
 */
export const SUMMARY_WINDOW_MIN = 180;

/** Seconds the push service keeps an undelivered summary: a phone that is off on Sunday evening gets it on Monday. */
export const SUMMARY_TTL_SEC = 24 * 60 * 60;

export type DueSummary = {
  kind: "week" | "month";
  /** A date in the period the summary screen should open. */
  date: string;
  /** The period to look for workouts in: [from, to). */
  from: Date;
  to: Date;
};

export function summariesDue(now: Date, timeZone: string): DueSummary[] {
  const tz = safeTimeZone(timeZone);
  const { date: today, weekday } = localParts(now, tz);
  const late = now.getTime() - zonedInstant(today, SUMMARY_MINUTES, tz);
  if (late < 0 || late >= SUMMARY_WINDOW_MIN * 60_000) return [];
  const midnight = (date: string) => new Date(zonedInstant(date, 0, tz));
  const tomorrow = shiftDate(today, 1);
  const out: DueSummary[] = [];
  // The week start setting is only on the device. Saturday is in the week that ends this weekend
  // for both settings (Monday to today, or last Sunday to yesterday), so the link holds Saturday.
  if (weekday === 0) out.push({ kind: "week", date: shiftDate(today, -1), from: midnight(shiftDate(today, -6)), to: midnight(tomorrow) });
  if (tomorrow.endsWith("-01")) out.push({ kind: "month", date: today, from: midnight(`${today.slice(0, 7)}-01`), to: midnight(tomorrow) });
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
