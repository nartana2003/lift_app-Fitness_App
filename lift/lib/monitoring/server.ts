/** Server-only parts of monitoring: the reminder check-in and sending before a function stops. */
import * as Sentry from "@sentry/nextjs";

/**
 * Runs the reminder job and tells Sentry's cron monitor how it went. Sentry's
 * free plan has one cron monitor, so only this job uses it. The schedule is the
 * Supabase timer's (migration 0011). Extra calls (the hourly GitHub backup) are
 * fine; an alert needs 3 missed or failed runs in a row.
 */
export function monitorReminders<T>(run: () => Promise<T>): Promise<T> {
  if (!Sentry.getClient()) return run();
  return Sentry.withMonitor("reminders", run, {
    schedule: { type: "crontab", value: "*/5 * * * *" },
    timezone: "Etc/UTC",
    checkinMargin: 5,
    maxRuntime: 5,
    failureIssueThreshold: 3,
    recoveryThreshold: 1,
  });
}

/**
 * Sends what is waiting (2 s at most). Cron routes await it before they answer,
 * because Vercel can stop the function right after. Other routes need nothing:
 * on Vercel the SDK itself keeps the function alive until its events are sent.
 */
export async function flushReports(): Promise<void> {
  if (!Sentry.getClient()) return;
  await Sentry.flush(2000).catch(() => false);
}
