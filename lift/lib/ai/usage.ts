/**
 * Server-only. Saves one row per Claude call in `ai_calls` (migration 0016):
 * token counts, model and outcome, never a prompt or an answer. The cost is
 * worked out in the database by the view `ai_cost_by_month`.
 *
 * Off when the server has no Supabase service role (local-only mode). A failed
 * save goes to monitoring and never reaches the caller.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { reportFailure } from "../monitoring/report";
import { adminConfiguredFrom } from "../push/endpoint";
import type { AiMessage } from "./client";

/** A save that takes longer is given up, so it cannot keep the function running. */
const SAVE_TIMEOUT_MS = 5000;

export type AiCall = {
  feature: string;
  /** "ok" or the failure reason. */
  outcome: string;
  durationMs: number;
  /** Unknown in local-only mode and in cron jobs. */
  userId?: string;
  /** Missing when Claude sent no answer. */
  message?: AiMessage;
};

/** The table row. The model and tokens are null when there was no answer. */
export function aiCallRow({ feature, outcome, durationMs, userId, message }: AiCall) {
  const usage = message?.usage;
  const count = (n: number | null | undefined) => (usage ? (n ?? 0) : null);
  return {
    user_id: userId ?? null,
    feature,
    model: message?.model ?? null,
    outcome,
    input_tokens: count(usage?.input_tokens),
    output_tokens: count(usage?.output_tokens),
    cache_write_tokens: count(usage?.cache_creation_input_tokens),
    cache_read_tokens: count(usage?.cache_read_input_tokens),
    web_searches: count(usage?.server_tool_use?.web_search_requests),
    duration_ms: Math.max(0, Math.round(durationMs)),
  };
}

/** Never rejects. */
export async function saveAiCall(db: () => SupabaseClient | Promise<SupabaseClient>, call: AiCall): Promise<void> {
  try {
    const { error } = await (await db()).from("ai_calls").insert(aiCallRow(call)).abortSignal(AbortSignal.timeout(SAVE_TIMEOUT_MS));
    if (error) reportFailure("usage", { table: "ai_calls", code: error.code });
  } catch {
    reportFailure("usage", { table: "ai_calls" });
  }
}

/**
 * Starts the save and returns at once. after() keeps the serverless function
 * alive until the save ends; the promise form starts it now, so a long cron run
 * that is cut off keeps the calls it already made.
 */
export function recordAiCall(call: AiCall): void {
  if (!adminConfiguredFrom(process.env)) return;
  const saved = saveAiCall(async () => (await import("../supabase/server")).supabaseAdmin(), call);
  try {
    after(saved);
  } catch {
    // Outside a Next.js request (a script): the save still runs.
  }
}
