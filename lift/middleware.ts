import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { isCronAuthorized, isCronPath } from "@/lib/cronAuth";
import { NEXT_PARAM, safeNext } from "@/lib/authRedirect";

// /api/cron is not on this list: cron routes have no user session and are
// gated by CRON_SECRET below instead of being open to everyone.
// /api/push/action (Skip today / Snooze from a notification) is posted by the
// service worker with a signed token instead of a session; the route checks
// the token (lib/push/reminderAction.ts).
const PUSH_ACTION_PATH = "/api/push/action";
const FEEDBACK_PATH = "/api/feedback";
const COACH_ACCESS_PATH = "/api/coach/access";
const FEEDBACK_REPLY = /^\/api\/feedback\/\d+\/reply$/;
// GitHub calls this with an HMAC signature instead of a session (lib/feedback/webhook.ts checks it).
const GITHUB_WEBHOOK_PATH = "/api/webhooks/github";
// Uptime check. The exact path only, answered without asking Supabase for a session.
const HEALTH_PATH = "/api/health";
const PUBLIC = ["/login", "/auth", "/manifest.webmanifest", "/sw.js", "/icon", PUSH_ACTION_PATH, GITHUB_WEBHOOK_PATH];

export async function middleware(request: NextRequest) {
  // Cron routes: require `Authorization: Bearer <CRON_SECRET>` in every mode,
  // including local-only. Route handlers must also check it (lib/cronAuth.ts).
  if (isCronPath(request.nextUrl.pathname)) {
    if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  if (request.nextUrl.pathname === HEALTH_PATH) return response;
  if (!supabaseConfigured) return response; // local-only mode until keys are added

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  // AI routes are fetched by the app, not navigated to: answer 401 JSON (the
  // client then keeps its rule-based fallback) instead of a login redirect.
  // withAiClient (lib/ai/guard.ts) checks the session again in the route.
  // Same for the push subscription route (lib/push/subscribe.ts checks again).
  // Only the exact /api/push/action path skips this, never a prefix of it.
  // Same for the feedback route (lib/feedback/submit.ts checks again) and the
  // Coach beta check (app/api/coach/access checks again).
  if (
    !user &&
    (path.startsWith("/api/ai/") || (path.startsWith("/api/push/") && path !== PUSH_ACTION_PATH) || path === FEEDBACK_PATH || path === COACH_ACCESS_PATH || FEEDBACK_REPLY.test(path))
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!user && !PUBLIC.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    // Return-to (lib/authRedirect.ts): after sign-in the user comes back here,
    // e.g. /save?url=... from the iOS Shortcut. Pages only, never /api.
    if (!path.startsWith("/api/")) {
      const next = safeNext(`${path}${request.nextUrl.search}`, "");
      if (next && next !== "/") url.searchParams.set(NEXT_PARAM, next);
    }
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  // Vercel runs middleware on Node and cannot load the Turbopack edge bundle (ESM in a CJS context).
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|webp)$).*)"],
};
