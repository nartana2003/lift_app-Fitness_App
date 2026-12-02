import { describe, expect, it, vi } from "vitest";
import {
  MIN_PASSWORD_LENGTH,
  RESET_NEEDS_EMAIL,
  RESET_PATH,
  RESET_SENT,
  requestPasswordReset,
  resetRedirectUrl,
  saveNewPassword,
  validateNewPassword,
  type ResetAuth,
} from "@/lib/passwordReset";
import { safeNext } from "@/lib/authRedirect";

function fakeAuth(over: Partial<{ reset: string | null; update: string | null }> = {}) {
  const calls: string[] = [];
  const auth: ResetAuth = {
    resetPasswordForEmail: vi.fn(async (email: string, o: { redirectTo: string }) => {
      calls.push(`reset:${email}:${o.redirectTo}`);
      return { error: over.reset ? { message: over.reset } : null };
    }),
    updateUser: vi.fn(async (a: { password: string }) => {
      calls.push(`update:${a.password}`);
      return { error: over.update ? { message: over.update } : null };
    }),
    signOut: vi.fn(async () => {
      calls.push("signOut");
    }),
  };
  return { auth, calls };
}

describe("resetRedirectUrl", () => {
  it("goes through the auth callback and on to /reset-password", () => {
    const url = new URL(resetRedirectUrl("https://lift.example"));
    expect(url.origin).toBe("https://lift.example");
    expect(url.pathname).toBe("/auth/callback");
    expect(url.searchParams.get("next")).toBe(RESET_PATH);
  });

  it("the return path survives the open-redirect guard", () => {
    expect(safeNext(RESET_PATH)).toBe(RESET_PATH);
  });
});

describe("requestPasswordReset", () => {
  it("asks for an email when the field is empty or blank, without calling Supabase", async () => {
    const { auth } = fakeAuth();
    expect(await requestPasswordReset(auth, "", "https://x.test")).toBe(RESET_NEEDS_EMAIL);
    expect(await requestPasswordReset(auth, "   ", "https://x.test")).toBe(RESET_NEEDS_EMAIL);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("sends the trimmed email with the callback redirect", async () => {
    const { auth, calls } = fakeAuth();
    expect(await requestPasswordReset(auth, "  a@b.co ", "https://x.test")).toBe(RESET_SENT);
    expect(calls).toEqual([`reset:a@b.co:${resetRedirectUrl("https://x.test")}`]);
  });

  it("gives the same answer for an unknown address or a generic failure", async () => {
    const { auth } = fakeAuth({ reset: "User not found" });
    expect(await requestPasswordReset(auth, "nobody@b.co", "https://x.test")).toBe(RESET_SENT);
  });

  it("passes a rate-limit message through so the user knows to wait", async () => {
    const { auth } = fakeAuth({ reset: "For security purposes, you can only request this after 52 seconds." });
    expect(await requestPasswordReset(auth, "a@b.co", "https://x.test")).toMatch(/52 seconds/);
  });
});

describe("validateNewPassword", () => {
  it("accepts a matching password of the minimum length", () => {
    expect(validateNewPassword("x".repeat(MIN_PASSWORD_LENGTH), "x".repeat(MIN_PASSWORD_LENGTH))).toBeNull();
  });
  it("rejects a short password", () => {
    expect(validateNewPassword("abc", "abc")).toBe(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
  });
  it("rejects a mismatch", () => {
    expect(validateNewPassword("secret1", "secret2")).toBe("Passwords do not match.");
  });
});

describe("saveNewPassword", () => {
  it("updates the password then signs out", async () => {
    const { auth, calls } = fakeAuth();
    expect(await saveNewPassword(auth, "secret1", "secret1")).toBeNull();
    expect(calls).toEqual(["update:secret1", "signOut"]);
  });

  it("does not call Supabase when the form is invalid", async () => {
    const { auth } = fakeAuth();
    expect(await saveNewPassword(auth, "secret1", "other")).toBe("Passwords do not match.");
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("returns the Supabase error and stays signed in", async () => {
    const { auth } = fakeAuth({ update: "Auth session missing!" });
    expect(await saveNewPassword(auth, "secret1", "secret1")).toBe("Auth session missing!");
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});
