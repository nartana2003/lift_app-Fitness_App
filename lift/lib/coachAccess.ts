/**
 * Server-only. Who may use the Coach beta (Priorities and limits, Build a
 * split, Optimise and their AI routes): the accounts in COACH_BETA_EMAILS.
 * `user` must come from the Supabase session check in lib/ai/guard.ts, never
 * from the request body, headers or user_metadata.
 */
import type { AiEnv } from "./ai/configured";
import { supabaseConfiguredFrom, type AiUser } from "./ai/guard";

/** COACH_BETA_EMAILS: comma separated, trimmed, case-insensitive. */
export function coachBetaEmails(env: AiEnv): string[] {
  return (env.COACH_BETA_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** Local-only mode has no accounts, so it is allowed. Otherwise the confirmed email must be listed; no list means nobody. */
export function coachAllowed(user: AiUser | null, env: AiEnv): boolean {
  if (!supabaseConfiguredFrom(env)) return true;
  const email = user?.email?.trim().toLowerCase();
  return !!email && coachBetaEmails(env).includes(email);
}
