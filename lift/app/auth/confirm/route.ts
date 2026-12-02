import { handleAuthConfirm } from "@/lib/authConfirm";
import { supabaseConfigured } from "@/lib/supabase/configured";

// Password reset e-mail link target. See lib/authConfirm.ts.
export async function GET(request: Request) {
  return handleAuthConfirm(request, async (tokenHash) => {
    if (!supabaseConfigured) return "not configured";
    const { supabaseServer } = await import("@/lib/supabase/server");
    const supabase = await supabaseServer();
    const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
    return error ? "verify failed" : null;
  });
}
