import { actionSigner, handleReminderCron, supabaseReminderStore } from "@/lib/push/reminderJob";
import { getPushSender } from "@/lib/push/send";
import { supabaseAdmin } from "@/lib/supabase/server";

// Gym-day reminder and summary pushes. Called every 5 minutes by Supabase pg_cron with
// `Authorization: Bearer <CRON_SECRET>`. See lib/push/reminderJob.ts.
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
