/** QA: Sentry unreachable or the DSN mistyped must not change or break a job. */
import { afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { handleReminderCron, type ReminderStore } from "../push/reminderJob";
import type { PushSender } from "../push/send";

const SECRET = "s".repeat(32);
const env = {
  CRON_SECRET: SECRET,
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "pub",
  VAPID_PRIVATE_KEY: "priv",
  VAPID_SUBJECT: "mailto:a@b.c",
};
const run = (users: () => Promise<[]>) =>
  handleReminderCron(new Request("http://localhost/api/cron/reminders", { headers: { authorization: `Bearer ${SECRET}` } }), {
    env,
    store: () => ({ loadTargets: users }) as unknown as ReminderStore,
    send: () => (async () => {}) as unknown as PushSender,
  });

afterAll(async () => {
  await Sentry.close(100);
  vi.unstubAllEnvs();
});

async function start(dsn: string) {
  await Sentry.close(100);
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", dsn);
  await import("../../sentry.server.config");
}

describe.each(["not-a-dsn", "http://k@127.0.0.1:1/1"])("DSN %s", (dsn) => {
  it("leaves the reminder job's answers alone", async () => {
    await expect(start(dsn)).resolves.toBeUndefined();
    const ok = await run(async () => []);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ users: 0, failed: 0 });
    const bad = await run(async () => {
      throw new Error("push_subscriptions unavailable");
    });
    expect(bad.status).toBe(500);
    expect(await bad.json()).toEqual({ error: "failed" });
  }, 15000);
});
