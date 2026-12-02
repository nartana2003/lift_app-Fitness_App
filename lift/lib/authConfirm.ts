/**
 * Server-only. GET /auth/confirm: the link in the password reset e-mail.
 * Unlike /auth/callback (PKCE code), this checks a `token_hash` and needs no
 * cookie from the browser that asked for the e-mail, so the link also works
 * when opened in another browser, the home-screen app or a mail app.
 * Only the recovery type is accepted. The redirect is always built on the
 * request's own origin and a safe `next` path (lib/authRedirect.ts).
 */
import { LOGIN_PATH, NEXT_PARAM, safeNext } from "./authRedirect";

/** Checks the recovery token and starts the session; returns an error message or null. */
export type TokenVerify = (tokenHash: string) => Promise<string | null>;

/** Longest token hash accepted before asking Supabase. */
const MAX_TOKEN_LENGTH = 512;

export async function handleAuthConfirm(request: Request, verify: TokenVerify): Promise<Response> {
  const url = new URL(request.url);
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const next = safeNext(url.searchParams.get(NEXT_PARAM));
  const toLogin = () => {
    const dest = new URL(LOGIN_PATH, url.origin);
    if (next !== "/") dest.searchParams.set(NEXT_PARAM, next);
    dest.searchParams.set("error", "link");
    return Response.redirect(dest, 303);
  };
  if (type !== "recovery" || !tokenHash || tokenHash.length > MAX_TOKEN_LENGTH) return toLogin();
  let failed: string | null;
  try {
    failed = await verify(tokenHash);
  } catch {
    failed = "verify failed";
  }
  if (failed) return toLogin();
  return Response.redirect(new URL(next, url.origin), 303);
}
