"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/client";
import { authCallbackUrl, NEXT_PARAM, safeNext } from "@/lib/authRedirect";
import { PasswordField } from "@/components/PasswordField";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { requestPasswordReset, RESET_LINK_FAILED, RESET_NEEDS_EMAIL, RESET_PATH } from "@/lib/passwordReset";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // /auth/callback sends an expired or reused confirmation or reset link back here.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("error") === "link") {
      setMsg(q.get(NEXT_PARAM) === RESET_PATH ? RESET_LINK_FAILED : "That link did not work. Sign in, or create the account again.");
    } else if (q.get("reset") === "done") {
      setMsg("Password updated. Sign in with your new password.");
    }
  }, []);

  async function forgot() {
    setMsg(null);
    if (!supabaseConfigured) return setMsg("Sign-in is not set up yet.");
    if (!email.trim()) return setMsg(RESET_NEEDS_EMAIL);
    setBusy(true);
    setMsg(await requestPasswordReset(supabaseBrowser().auth, email, window.location.origin));
    setBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (mode === "signup" && password !== confirm) return setMsg("Passwords do not match.");
    setBusy(true);
    const supabase = supabaseBrowser();
    // Return-to: only a same-origin relative path is ever used (lib/authRedirect.ts).
    const next = safeNext(new URLSearchParams(window.location.search).get(NEXT_PARAM));
    const { data, error } =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({
            email,
            password,
            options: { emailRedirectTo: authCallbackUrl(window.location.origin, next) },
          });
    setBusy(false);
    if (error) return setMsg(error.message);
    if (mode === "signup" && !data.session) {
      return setMsg("Check your email to confirm your account, then sign in.");
    }
    router.replace(next);
    router.refresh();
  }

  return (
    <main className="pt-safe min-h-dvh flex flex-col justify-center px-6 max-w-md mx-auto">
      <h1 className="text-5xl font-black text-accent tracking-tight">Lift</h1>
      <p className="text-muted mt-2 mb-10">Track every rep. See every gain.</p>

      <form onSubmit={submit} className="space-y-3">
        <input
          className="field"
          type="email"
          autoComplete="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <PasswordField
          value={password}
          onChange={setPassword}
          placeholder="Password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
        />
        {mode === "signup" && (
          <PasswordField
            value={confirm}
            onChange={setConfirm}
            placeholder="Confirm password"
            autoComplete="new-password"
          />
        )}
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? "…" : mode === "signin" ? "Sign in" : "Create account"}
        </button>
      </form>

      {msg && <p className="mt-4 text-sm text-warn">{msg}</p>}

      {mode === "signin" && (
        <button type="button" className="mt-4 text-sm text-muted self-start" disabled={busy} onClick={() => void forgot()}>
          Forgot password?
        </button>
      )}

      <button
        className="mt-6 text-sm text-muted"
        onClick={() => {
          setMode(mode === "signin" ? "signup" : "signin");
          setConfirm("");
          setMsg(null);
        }}
      >
        {mode === "signin" ? "New here? Create an account" : "Have an account? Sign in"}
      </button>
    </main>
  );
}
