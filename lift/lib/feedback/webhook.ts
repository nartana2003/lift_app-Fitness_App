/**
 * Server-only. POST /api/webhooks/github: GitHub tells us when a feedback issue
 * is closed as completed or the repo owner comments on it, and the user who
 * sent that feedback gets a web push. The push never carries the comment text.
 *
 * Order: GITHUB_WEBHOOK_SECRET set (503) -> HMAC signature of the raw body (401)
 * -> event filter (ignored events answer 200) -> look up the issue's user ->
 * push to that user's devices; gone subscriptions are deleted.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toPushSub, vapidConfiguredFrom, adminConfiguredFrom, type PushEnv, type PushSub } from "../push/endpoint";
import type { PushSender } from "../push/send";
import { repoOwner, USER_REPLY_PREFIX } from "./submit";

export const MAX_WEBHOOK_BYTES = 1_000_000;

export type FeedbackEvent = { issue: number; kind: "fixed" | "reply" };

export interface WebhookStore {
  /** User who sent the feedback behind this issue, or null. */
  userForIssue(issueNumber: number): Promise<string | null>;
  subscriptions(userId: string): Promise<PushSub[]>;
  removeSubscription(endpoint: string): Promise<void>;
}

export type WebhookDeps = {
  env: PushEnv;
  store: () => WebhookStore;
  send: () => PushSender;
};

/** GitHub sends "sha256=<hex of HMAC-SHA256(secret, raw body)>" in X-Hub-Signature-256. */
export function verifySignature(secret: string, rawBody: string, header: string | null): boolean {
  if (!secret || !header) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The events that should push: an issue closed as completed, or a comment
 * created by the repo owner (not a bot, not a "User:" reply from the app).
 * Anything else is null.
 */
export function feedbackEvent(event: string | null, payload: unknown, owner: string): FeedbackEvent | null {
  if (!isObj(payload) || !isObj(payload.issue) || typeof payload.issue.number !== "number") return null;
  const issue = payload.issue.number;
  if (event === "issues") {
    return payload.action === "closed" && payload.issue.state_reason === "completed" ? { issue, kind: "fixed" } : null;
  }
  if (event === "issue_comment") {
    const c = payload.comment;
    if (payload.action !== "created" || !isObj(c) || !isObj(c.user) || typeof c.body !== "string") return null;
    if (typeof c.user.login !== "string" || c.user.login.toLowerCase() !== owner.toLowerCase() || c.user.type === "Bot") return null;
    return c.body.startsWith(USER_REPLY_PREFIX) ? null : { issue, kind: "reply" };
  }
  return null;
}

/** Push body for the service worker (public/sw.js). Tapping it opens Profile > Feedback. */
export function feedbackPayload(kind: FeedbackEvent["kind"]): string {
  return JSON.stringify({
    title: "Lift",
    body: kind === "fixed" ? "Your feedback was fixed" : "New reply to your feedback",
    url: "/profile?feedback=open",
    tag: "feedback",
    kind: "feedback",
  });
}

export async function handleGithubWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  const secret = deps.env.GITHUB_WEBHOOK_SECRET?.trim();
  if (!secret) return Response.json({ unavailable: true }, { status: 503 });
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  if (raw.length > MAX_WEBHOOK_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
  if (!verifySignature(secret, raw, req.headers.get("x-hub-signature-256"))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const ev = feedbackEvent(req.headers.get("x-github-event"), payload, repoOwner({ GITHUB_FEEDBACK_REPO: deps.env.GITHUB_FEEDBACK_REPO }));
  if (!ev) return Response.json({ ignored: true });
  if (!vapidConfiguredFrom(deps.env) || !adminConfiguredFrom(deps.env)) return Response.json({ unavailable: true }, { status: 503 });

  try {
    const store = deps.store();
    const userId = await store.userForIssue(ev.issue);
    if (!userId) return Response.json({ ignored: true });
    const send = deps.send();
    const payloadText = feedbackPayload(ev.kind);
    let sent = 0;
    for (const sub of await store.subscriptions(userId)) {
      let res;
      try {
        res = await send(sub, payloadText);
      } catch {
        res = { ok: false as const, gone: false };
      }
      if (res.ok) sent++;
      else if (res.gone) await store.removeSubscription(sub.endpoint).catch(() => {});
    }
    return Response.json({ sent });
  } catch {
    return Response.json({ error: "failed" }, { status: 500 });
  }
}

/** WebhookStore backed by the service-role Supabase client (bypasses RLS; server only). */
export function supabaseWebhookStore(admin: SupabaseClient): WebhookStore {
  return {
    async userForIssue(issueNumber) {
      const { data, error } = await admin.from("feedback").select("user_id").eq("issue_number", issueNumber).limit(1);
      if (error) throw new Error("select failed");
      const id = (data as { user_id?: unknown }[] | null)?.[0]?.user_id;
      return typeof id === "string" ? id : null;
    },
    async subscriptions(userId) {
      const { data, error } = await admin.from("push_subscriptions").select("endpoint, keys").eq("user_id", userId).limit(50);
      if (error) throw new Error("select failed");
      return ((data ?? []) as { endpoint: unknown; keys: unknown }[]).map((s) => toPushSub(s)).filter((s): s is PushSub => !!s);
    },
    async removeSubscription(endpoint) {
      const { error } = await admin.from("push_subscriptions").delete().eq("endpoint", endpoint);
      if (error) throw new Error("delete failed");
    },
  };
}
