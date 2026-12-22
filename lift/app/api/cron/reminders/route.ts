import { actionSigner, handleReminderCron, supabaseReminderStore } from "@/lib/push/reminderJob";
import { getPushSender } from "@/lib/push/send";
import { supabaseAdmin } from "@/lib/supabase/server";

// Gym-day reminder and summary pushes. Called hourly with `Authorization: Bearer <CRON_SECRET>`
// by Supabase pg_cron (POST) and, as a backup, GitHub Actions (GET). See lib/push/reminderJob.ts.
// Adds Skip today / Snooze buttons handled by /api/push/action.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handleReminderCron(req, {
    env: process.env,
    store: () => supabaseReminderStore(supabaseAdmin()),
    send: () => getPushSender(process.env),
    extras: () => ({
      signAction: actionSigner(process.env.CRON_SECRET ?? "", new Date()),
    }),
  });
}

// Supabase calls with POST so that an app deployed before sends were recorded, which only has
// GET, refuses it instead of sending twice (supabase/migrations/0011_push_schedule.sql).
export const POST = GET;
