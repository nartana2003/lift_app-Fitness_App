/**
 * Forgot-password flow, pure and testable. The reset e-mail link goes through
 * /auth/callback (lib/authCallback.ts), which exchanges the one-time code for a
 * session and then sends the user to /reset-password to choose a new password.
 */
import { authCallbackUrl } from "./authRedirect";

export const RESET_PATH = "/reset-password";

/** Same minimum as the sign-up form (minLength on the password field). */
export const MIN_PASSWORD_LENGTH = 6;

/** The slice of supabase.auth the flow uses, so tests can pass a fake. */
export type ResetAuth = {
  resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<{ error: { message: string } | null }>;
  updateUser(attrs: { password: string }): Promise<{ error: { message: string } | null }>;
  signOut(): Promise<unknown>;
};

export const RESET_SENT = "If an account exists for that email, a reset link is on its way. Check your inbox and spam.";
export const RESET_NEEDS_EMAIL = "Enter your email above first.";

/** Message for the login page when a recovery link failed (expired, reused or opened on another device). */
export const RESET_LINK_FAILED = "That reset link has expired or was already used. Request a new one.";

/** Where the e-mail link lands: `${origin}/auth/callback?next=/reset-password`. */
export function resetRedirectUrl(origin: string): string {
  return authCallbackUrl(origin, RESET_PATH);
}

/** Sends the reset e-mail. Returns a message for the user, shown as is. */
export async function requestPasswordReset(auth: ResetAuth, email: string, origin: string): Promise<string> {
  const address = email.trim();
  if (!address) return RESET_NEEDS_EMAIL;
  const { error } = await auth.resetPasswordForEmail(address, { redirectTo: resetRedirectUrl(origin) });
  // An unknown address gets the same message as a known one, so the form cannot be used to probe for accounts.
  return error && /rate|too many|seconds/i.test(error.message) ? error.message : RESET_SENT;
}

/** Error message for the new-password form, or null when it can be submitted. */
export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== confirm) return "Passwords do not match.";
  return null;
}

/**
 * Saves the new password for the recovery session, then signs out so the user
 * signs in again with it. Returns an error message or null on success.
 */
export async function saveNewPassword(auth: ResetAuth, password: string, confirm: string): Promise<string | null> {
  const invalid = validateNewPassword(password, confirm);
  if (invalid) return invalid;
  const { error } = await auth.updateUser({ password });
  if (error) return error.message;
  await auth.signOut();
  return null;
}
