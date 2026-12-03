import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { feedbackEvent, feedbackPayload, handleGithubWebhook, verifySignature, type WebhookStore } from "../webhook";

const SECRET = "whsec";
const SUB = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } };
const ENV = {
  GITHUB_WEBHOOK_SECRET: SECRET,
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "k",
  VAPID_PRIVATE_KEY: "p",
  VAPID_SUBJECT: "mailto:a@b.c",
  NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "svc",
};
const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

function run(event: string, payload: unknown, o: { sig?: string | null; env?: Record<string, string>; user?: string | null; gone?: boolean } = {}) {
  const sent: string[] = [];
  const removed: string[] = [];
  const store: WebhookStore = {
    userForIssue: async () => (o.user === undefined ? "u1" : o.user),
    subscriptions: async () => [SUB],
    removeSubscription: async (e) => void removed.push(e),
  };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "x-github-event": event };
  if (o.sig !== null) headers["x-hub-signature-256"] = o.sig ?? sign(body);
  const res = handleGithubWebhook(new Request("http://localhost/api/webhooks/github", { method: "POST", body, headers }), {
    env: o.env ?? ENV,
    store: () => store,
    send: () => async (_s, p) => {
      sent.push(p);
      return o.gone ? { ok: false, gone: true } : { ok: true };
    },
  });
  return { res, sent, removed };
}

const closed = (reason: string) => ({ action: "closed", issue: { number: 5, state_reason: reason } });
const comment = (login: string, body = "hello", type = "User") => ({ action: "created", issue: { number: 5 }, comment: { body, user: { login, type } } });

describe("verifySignature", () => {
  it("accepts the right HMAC and rejects the rest", () => {
    expect(verifySignature(SECRET, "{}", sign("{}"))).toBe(true);
    expect(verifySignature(SECRET, "{}", sign("{ }"))).toBe(false);
    expect(verifySignature(SECRET, "{}", null)).toBe(false);
    expect(verifySignature("", "{}", sign("{}"))).toBe(false);
    expect(verifySignature(SECRET, "{}", "sha256=short")).toBe(false);
  });
});

describe("feedbackEvent", () => {
  it("fires on completed close and owner comment only", () => {
    expect(feedbackEvent("issues", closed("completed"), "o")).toEqual({ issue: 5, kind: "fixed" });
    expect(feedbackEvent("issues", closed("not_planned"), "o")).toBeNull();
    expect(feedbackEvent("issues", { action: "opened", issue: { number: 5 } }, "o")).toBeNull();
    expect(feedbackEvent("issue_comment", comment("o"), "o")).toEqual({ issue: 5, kind: "reply" });
    expect(feedbackEvent("issue_comment", comment("O"), "o")).toEqual({ issue: 5, kind: "reply" });
    expect(feedbackEvent("issue_comment", comment("stranger"), "o")).toBeNull();
    expect(feedbackEvent("issue_comment", comment("o", "User: mine"), "o")).toBeNull();
    expect(feedbackEvent("issue_comment", comment("o", "x", "Bot"), "o")).toBeNull();
    expect(feedbackEvent("issue_comment", { ...comment("o"), action: "edited" }, "o")).toBeNull();
    expect(feedbackEvent("ping", {}, "o")).toBeNull();
    expect(feedbackEvent("issues", null, "o")).toBeNull();
  });
});

describe("feedbackPayload", () => {
  it("has fixed text, no comment, and opens Profile feedback", () => {
    const fixed = JSON.parse(feedbackPayload("fixed"));
    expect(fixed.body).toBe("Your feedback was fixed");
    expect(JSON.parse(feedbackPayload("reply")).body).toBe("New reply to your feedback");
    expect(fixed.url).toBe("/profile?feedback=open");
  });
});

describe("handleGithubWebhook", () => {
  it("503 without a secret, 401 on bad or missing signature", async () => {
    expect((await run("issues", closed("completed"), { env: {} }).res).status).toBe(503);
    expect((await run("issues", closed("completed"), { sig: "sha256=00" }).res).status).toBe(401);
    expect((await run("issues", closed("completed"), { sig: null }).res).status).toBe(401);
  });
  it("pushes to the feedback owner on a fix", async () => {
    const r = run("issues", closed("completed"));
    expect(await (await r.res).json()).toEqual({ sent: 1 });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).not.toContain("hello");
  });
  it("pushes on an owner comment (default owner)", async () => {
    const r = run("issue_comment", comment("nartana2003", "secret text"));
    expect((await r.res).status).toBe(200);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).not.toContain("secret text");
  });
  it("ignores user replies, strangers, not planned, and unknown issues", async () => {
    for (const r of [
      run("issue_comment", comment("nartana2003", "User: hi")),
      run("issue_comment", comment("stranger")),
      run("issues", closed("not_planned")),
      run("issues", closed("completed"), { user: null }),
    ]) {
      expect(await (await r.res).json()).toEqual({ ignored: true });
      expect(r.sent).toEqual([]);
    }
  });
  it("deletes gone subscriptions", async () => {
    const r = run("issues", closed("completed"), { gone: true });
    expect(await (await r.res).json()).toEqual({ sent: 0 });
    expect(r.removed).toEqual([SUB.endpoint]);
  });
  it("sends nothing when push is not configured", async () => {
    const r = run("issues", closed("completed"), { env: { GITHUB_WEBHOOK_SECRET: SECRET } });
    expect((await r.res).status).toBe(503);
  });
});
