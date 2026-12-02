-- planned_days.reminder_time (time of day, nullable)
--
-- A gym day's own reminder time ("HH:MM", local). Null = use the weekday time
-- or the default reminder time kept in profiles.reminders (the dayTimes and
-- time fields). Written by the app from the Weekly Plan day panel
-- (lib/offline/remote.ts always sends it, null to clear) and read by the
-- reminder job (lib/push/reminderJob.ts).

alter table public.planned_days add column if not exists reminder_time time;
