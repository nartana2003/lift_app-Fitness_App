import { getPushSender } from "@/lib/push/send";
import { supabaseAdmin } from "@/lib/supabase/server";
import { handleGithubWebhook, supabaseWebhookStore } from "@/lib/feedback/webhook";

// GitHub webhook (Issues and Issue comments events) that pushes feedback fixes and replies.
// Needs GITHUB_WEBHOOK_SECRET, the same secret as in GitHub > Settings > Webhooks. See lib/feedback/webhook.ts.
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleGithubWebhook(req, {
    env: process.env,
    store: () => supabaseWebhookStore(supabaseAdmin()),
    send: () => getPushSender(process.env),
  });
}
