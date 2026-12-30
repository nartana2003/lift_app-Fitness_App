import { aiUnauthorized, currentAiUser, supabaseConfiguredFrom } from "@/lib/ai/guard";
import { coachAllowed } from "@/lib/coachAccess";

export const dynamic = "force-dynamic";

/**
 * GET -> 200 { allowed: boolean }: may this account use the Coach beta? Only
 * decides what the app shows; the Coach AI routes check again themselves.
 * 401 {error:"unauthorized"} when signed out or when the session lookup fails.
 */
export async function GET(): Promise<Response> {
  const env = process.env;
  const user = supabaseConfiguredFrom(env) ? await currentAiUser() : null;
  if (!user && supabaseConfiguredFrom(env)) return aiUnauthorized();
  return Response.json({ allowed: coachAllowed(user, env) }, { headers: { "Cache-Control": "no-store" } });
}
