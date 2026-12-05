/**
 * Pure, server-safe. The extra reminder nudge the /api/cron/reminders job can
 * send next to the gym-day reminder (lib/push/schedule.ts):
 *
 * - "behind on weekly goal": on Thursday at the reminder time, when any muscle
 *   is short of its weekly set target (Monday to now). Uses the "You're behind
 *   nudge" switch (settings.behindNudge).
 *
 * It is silent on a skipped day and while a snooze is running, and is due in
 * the same (now - windowMin, now] window as the gym reminder, so it is sent
 * once.
 */
import type { ReminderSettings, SnoozeMin } from "../reminders";
import { creditSets, type CreditMuscles } from "../muscleCredit";
import { goalProgress } from "../stats";
import { DEFAULT_WINDOW_MIN, localParts, normalizeServerReminder, safeTimeZone, shiftDate, timeForDate, zonedInstant, type ServerReminder } from "./schedule";

export type NudgeReminder = ServerReminder & Pick<ReminderSettings, "behindNudge" | "snoozeMin">;

/** Copies of the lib/reminders.ts values (a client-only module); nudges.test.ts checks they agree. */
export const NUDGE_SNOOZE_OPTIONS = [15, 30, 60, 120] as const satisfies readonly SnoozeMin[];
type _AllSnoozes = Exclude<SnoozeMin, (typeof NUDGE_SNOOZE_OPTIONS)[number]> extends never ? true : never;
const _allSnoozes: _AllSnoozes = true;
void _allSnoozes;

/** JS weekday of the "behind" nudge (Thursday). */
export const BEHIND_WEEKDAY = 4;

/** Stored settings to clean values, with the nudge switch. Defaults match DEFAULT_REMINDERS. */
export function normalizeNudgeReminder(raw: unknown): NudgeReminder {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    ...normalizeServerReminder(raw),
    behindNudge: typeof r.behindNudge === "boolean" ? r.behindNudge : true,
    snoozeMin: (NUDGE_SNOOZE_OPTIONS as readonly unknown[]).includes(r.snoozeMin) ? (r.snoozeMin as SnoozeMin) : 60,
  };
}

/** A logged set from this week, with its workout's start time. */
export type NudgeSet = { started_at: string; exercise_id: string; is_warmup?: boolean };

/** What the job loads per user for the nudges. */
export type NudgeData = {
  /** Sets from workouts of the last 8 days. */
  weekSets: NudgeSet[];
  /** Weekly set target per muscle group. */
  targets: Record<string, number>;
};

export type DueNudge = { kind: "behind"; date: string; setsLeft: number; muscles: number };

const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** The local date (today or yesterday) whose `minutesOf(date)` + `afterMin` falls in the window ending at `now`. */
function dueDate(now: Date, tz: string, minutesOf: (date: string) => number, afterMin: number, windowMin: number): string | null {
  const nowMs = now.getTime();
  const today = localParts(now, tz).date;
  for (const back of [0, 1]) {
    const date = shiftDate(today, -back);
    const at = zonedInstant(date, minutesOf(date), tz) + afterMin * 60_000;
    if (nowMs - at >= 0 && nowMs - at < windowMin * 60_000) return date;
  }
  return null;
}

const snoozing = (r: NudgeReminder, now: Date) => !!r.snoozedUntil && Date.parse(r.snoozedUntil) > now.getTime();

/**
 * "Behind on weekly goal" due in the window ending at `now`, or null.
 * `muscleOf` gives an exercise's muscles; sets are credited like periodStats()
 * in lib/progress.ts (creditSets: 1 per primary, half per secondary muscle);
 * warm-ups do not count.
 */
export function behindDue(
  raw: unknown,
  data: Pick<NudgeData, "weekSets" | "targets">,
  muscleOf: (exerciseId: string) => CreditMuscles | undefined,
  now: Date,
  timeZone: string,
  windowMin: number = DEFAULT_WINDOW_MIN,
  dateTimes: Readonly<Record<string, string>> = {},
): DueNudge | null {
  const r = normalizeNudgeReminder(raw);
  if (!r.behindNudge || snoozing(r, now)) return null;
  const tz = safeTimeZone(timeZone);
  const date = dueDate(now, tz, (d) => toMin(timeForDate(r, d, dateTimes)), 0, windowMin);
  if (!date || date === r.skipDate || weekdayOf(date) !== BEHIND_WEEKDAY) return null;

  const monday = shiftDate(date, -((weekdayOf(date) + 6) % 7));
  const nowMs = now.getTime();
  const sets: Record<string, number> = {};
  for (const s of data.weekSets) {
    if (s.is_warmup || typeof s.started_at !== "string") continue;
    const t = Date.parse(s.started_at);
    if (!Number.isFinite(t) || t > nowMs) continue;
    const day = localParts(new Date(t), tz).date;
    if (day < monday || day > date) continue;
    creditSets(sets, muscleOf(s.exercise_id));
  }
  const targets: Record<string, number> = {};
  for (const [m, n] of Object.entries(data.targets)) if (Number.isInteger(n) && n > 0) targets[m] = n;
  const short = goalProgress(sets, targets).filter((g) => g.remaining > 0);
  if (!short.length) return null;
  // Half sets from secondary muscles round up: only whole sets can be done.
  return { kind: "behind", date, setsLeft: Math.ceil(short.reduce((a, g) => a + g.remaining, 0)), muscles: short.length };
}

export type NudgePayload = { title: string; body: string; url: string; tag: string; kind: "reminder" };

/** Notification shown by public/sw.js. Plain text, no emojis. */
export function nudgePayload(due: DueNudge): NudgePayload {
  const sets = due.setsLeft === 1 ? "1 set" : `${due.setsLeft} sets`;
  const muscles = due.muscles === 1 ? "1 muscle" : `${due.muscles} muscles`;
  return {
    title: "Lift",
    body: `You're behind on your weekly goal: ${sets} left across ${muscles}.`,
    url: "/",
    tag: `lift-behind-${due.date}`,
    kind: "reminder",
  };
}

export type NotificationAction = { action: "skip" | "snooze"; title: string };

/** Skip today and Snooze buttons on a planned-day notification. */
export function reminderActions(snoozeMin: number): NotificationAction[] {
  const label = snoozeMin < 60 ? `${snoozeMin} min` : `${snoozeMin / 60} h`;
  return [
    { action: "skip", title: "Skip today" },
    { action: "snooze", title: `Snooze ${label}` },
  ];
}
