"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { PasswordField } from "@/components/PasswordField";
import { LOGIN_PATH } from "@/lib/authRedirect";
import { saveNewPassword, validateNewPassword } from "@/lib/passwordReset";

// Target of the reset e-mail link: /auth/callback has already turned the link
// into a session, so the user only picks a new password here.
export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = validateNewPassword(password, confirm);
    if (invalid) return setMsg(invalid);
    if (!supabaseConfigured) return setMsg("Sign-in is not set up yet.");
    setMsg(null);
    setBusy(true);
    const failed = await saveNewPassword(supabaseBrowser().auth, password, confirm);
    setBusy(false);
    if (failed) return setMsg(failed);
    router.replace(`${LOGIN_PATH}?reset=done`);
  }

  return (
    <main className="pt-safe min-h-dvh flex flex-col justify-center px-6 max-w-md mx-auto">
      <h1 className="text-5xl font-black text-accent tracking-tight">Lift</h1>
      <p className="text-muted mt-2 mb-10">Choose a new password.</p>

      <form onSubmit={submit} className="space-y-3">
        <PasswordField value={password} onChange={setPassword} placeholder="New password" autoComplete="new-password" />
        <PasswordField value={confirm} onChange={setConfirm} placeholder="Confirm new password" autoComplete="new-password" />
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? "…" : "Save password"}
        </button>
      </form>

      {msg && <p className="mt-4 text-sm text-warn">{msg}</p>}
    </main>
  );
}
