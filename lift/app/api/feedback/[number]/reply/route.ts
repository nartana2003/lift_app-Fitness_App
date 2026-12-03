import { supabaseUserResolver } from "@/lib/ai/guard";
import { DEFAULT_FEEDBACK_REPO, feedbackLimiter, githubFeedback, handleFeedbackReply, supabaseFeedbackStore } from "@/lib/feedback/submit";
import { supabaseServer } from "@/lib/supabase/server";

// Reply to your own feedback issue. See handleFeedbackReply in lib/feedback/submit.ts.
export async function POST(req: Request, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  return handleFeedbackReply(req, /^\d{1,9}$/.test(number) ? Number(number) : NaN, {
    env: process.env,
    resolveUser: supabaseUserResolver,
    github: () => githubFeedback(process.env.GITHUB_FEEDBACK_TOKEN!.trim(), process.env.GITHUB_FEEDBACK_REPO?.trim() || DEFAULT_FEEDBACK_REPO),
    store: async () => supabaseFeedbackStore(await supabaseServer()),
    limiter: feedbackLimiter,
  });
}
