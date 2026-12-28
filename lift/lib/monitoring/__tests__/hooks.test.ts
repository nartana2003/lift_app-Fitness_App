import Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Which quiet failures are reported, and with what. The answers of these functions are
// covered by their own tests (ai.test.ts, job.test.ts, reminderJob.test.ts).

const report = vi.hoisted(() => ({ reportFailure: vi.fn() }));
const server = vi.hoisted(() => ({ flushReports: vi.fn(async () => {}), monitorReminders: vi.fn((run: () => Promise<unknown>) => run()) }));
vi.mock("../report", () => report);
vi.mock("../server", () => server);

import { runAi, type AiClient, type AiMessage } from "../../ai/client";
import { handleCronJob } from "../../cron/job";
import { handleReminderCron, type ReminderStore } from "../../push/reminderJob";
import type { PushSender } from "../../push/send";

const SECRET = "s".repeat(32);
const ENV = {
  CRON_SECRET: SECRET,
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "pub",
  VAPID_PRIVATE_KEY: "priv",
  VAPID_SUBJECT: "mailto:a@b.c",
};
const req = (auth = `Bearer ${SECRET}`) => new Request("http://localhost/api/cron/x", { headers: { authorization: auth } });
const reports = () => report.reportFailure.mock.calls;

beforeEach(() => vi.clearAllMocks());

describe("runAi", () => {
  const ask = { messages: [{ role: "user" as const, content: "my prompt" }] };
  const failing = (err: unknown): AiClient => ({ createMessage: async () => { throw err; } });
  const stopping = (stop_reason: string): AiClient => ({ createMessage: async () => ({ content: [], stop_reason }) as unknown as AiMessage });

  it("reports the feature and reason only", async () => {
    const cases: [AiClient, string][] = [
      [failing(new Anthropic.RateLimitError(429, undefined, "my prompt", new Headers())), "rate_limited"],
      [failing(new Anthropic.AuthenticationError(401, undefined, "sk-key", new Headers())), "key_rejected"],
      [failing(new Anthropic.APIConnectionError({ message: "offline" })), "no_connection"],
      [failing(new Error("my prompt")), "error"],
      [stopping("refusal"), "refused"],
      [stopping("max_tokens"), "truncated"],
    ];
    for (const [client] of cases) await runAi(client, ask, "summary");
    expect(reports()).toEqual(cases.map(([, reason]) => ["ai", { feature: "summary", reason }]));
  });

  it("reports nothing without a key or on success", async () => {
    await runAi(null, ask, "summary");
    await runAi(stopping("end_turn"), ask, "summary");
    expect(reports()).toEqual([]);
  });
});

describe("handleCronJob", () => {
  it("reports a job that throws, then flushes", async () => {
    const err = new Error("query failed");
    const res = await handleCronJob(req(), { job: "plateaus", env: ENV, run: async () => { throw err; } });
    expect(res.status).toBe(500);
    expect(reports()).toEqual([["cron", { job: "plateaus" }, err]]);
    expect(server.flushReports).toHaveBeenCalledOnce();
  });

  it("reports users that failed as a count and keeps the answer", async () => {
    const res = await handleCronJob(req(), { job: "plateaus", env: ENV, run: async () => ({ users: 4, failed: 2 }) });
    expect(await res.json()).toEqual({ users: 4, failed: 2 });
    expect(reports()).toEqual([["cron", { job: "plateaus", reason: "some users failed", failed: 2 }]]);
  });

  it("reports nothing for a clean run or a rejected call", async () => {
    await handleCronJob(req(), { job: "plateaus", env: ENV, run: async () => ({ failed: 0 }) });
    await handleCronJob(req("Bearer wrong"), { job: "plateaus", env: ENV, run: async () => 1 });
    expect(reports()).toEqual([]);
  });
});

describe("handleReminderCron", () => {
  const NOW = new Date("2026-03-02T18:00:00Z");
  const store = (endpoints: string[]): ReminderStore => ({
    loadTargets: async () => [
      {
        userId: "u1",
        timezone: "UTC",
        reminders: { enabled: true, time: "18:00", days: [0, 1, 2, 3, 4, 5, 6] },
        gymDates: ["2026-03-02"],
        dateTimes: { "2026-03-02": "18:00" },
        subscriptions: endpoints.map((endpoint) => ({ endpoint, keys: { p256dh: "p", auth: "a" } })),
      },
    ],
    removeSubscription: async () => {},
    claim: async () => true,
    release: async () => {},
  });
  const run = (send: PushSender, s = store(["https://push/one", "https://push/gone"]), auth?: string) =>
    handleReminderCron(req(auth), { env: ENV, store: () => s, send: () => send, now: () => NOW });

  it("reports failed pushes as a count, without the endpoint and without gone devices", async () => {
    const res = await run(async (sub) => ({ ok: false, gone: sub.endpoint.endsWith("gone") }));
    expect(await res.json()).toMatchObject({ failed: 2, removed: 1 });
    expect(reports()).toEqual([["push", { job: "reminders", failed: 1 }]]);
    expect(server.monitorReminders).toHaveBeenCalledOnce();
    expect(server.flushReports).toHaveBeenCalledOnce();
  });

  it("reports nothing when the only failure is a gone device", async () => {
    await run(async () => ({ ok: false, gone: true }));
    expect(reports()).toEqual([]);
  });

  it("reports a run that throws and still answers a plain 500", async () => {
    const err = new Error("profiles unavailable");
    const res = await run(async () => ({ ok: true }), { ...store([]), loadTargets: async () => { throw err; } });
    expect([res.status, await res.json()]).toEqual([500, { error: "failed" }]);
    expect(reports()).toEqual([["cron", { job: "reminders" }, err]]);
    expect(server.flushReports).toHaveBeenCalledOnce();
  });

  it("a call without the secret sends no check-in", async () => {
    expect((await run(async () => ({ ok: true }), undefined, "Bearer wrong")).status).toBe(401);
    expect(server.monitorReminders).not.toHaveBeenCalled();
  });
});
