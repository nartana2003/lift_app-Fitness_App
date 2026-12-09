/**
 * Pure, server-safe. Reminder settings the /api/cron/reminders job and the
 * Skip / Snooze action route read from profiles.reminders, and the Skip today /
 * Snooze buttons on a planned-day notification (lib/push/schedule.ts sends it).
 */
import type { ReminderSettings, SnoozeMin } from "../reminders";
import { normalizeServerReminder, type ServerReminder } from "./schedule";

export type NudgeReminder = ServerReminder & Pick<ReminderSettings, "snoozeMin">;

/** Copies of the lib/reminders.ts values (a client-only module); nudges.test.ts checks they agree. */
export const NUDGE_SNOOZE_OPTIONS = [15, 30, 60, 120] as const satisfies readonly SnoozeMin[];
type _AllSnoozes = Exclude<SnoozeMin, (typeof NUDGE_SNOOZE_OPTIONS)[number]> extends never ? true : never;
const _allSnoozes: _AllSnoozes = true;
void _allSnoozes;

/** Stored settings to clean values, with the snooze length. Defaults match DEFAULT_REMINDERS. Unknown keys are dropped. */
export function normalizeNudgeReminder(raw: unknown): NudgeReminder {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    ...normalizeServerReminder(raw),
    snoozeMin: (NUDGE_SNOOZE_OPTIONS as readonly unknown[]).includes(r.snoozeMin) ? (r.snoozeMin as SnoozeMin) : 60,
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
