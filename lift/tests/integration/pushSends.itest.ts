import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runReminderJob, supabaseReminderStore } from "@/lib/push/reminderJob";
import type { PushSender } from "@/lib/push/send";
import { admin, createUser, deleteUser, type TestUser } from "./local";

// Migration 0011 with the real reminder job: a push is sent once however many schedulers call it, summaries
// only go to accounts with a workout in the period, and the pg_cron job calls the app only when it is set up.
// The sender is a fake: nothing is pushed.
let alice: TestUser;
let bob: TestUser;
const SUNDAY_EVENING = new Date("2026-12-20T20:01:00Z");
const endpoints = { alice: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, bob: `https://fcm.googleapis.com/fcm/send/${randomUUID()}` };
const store = supabaseReminderStore(admin);

const must = async (q: PromiseLike<{ error: unknown }>) => {
  const { error } = await q;
  if (error) throw error;
};
const workout = (user: TestUser, started_at: string, ended_at: string | null) => must(user.client.from("workouts").insert({ id: randomUUID(), started_at, ended_at }));

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  for (const [user, endpoint] of [[alice, endpoints.alice], [bob, endpoints.bob]] as const) {
    await must(admin.from("push_subscriptions").insert({ user_id: user.id, endpoint, keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } }));
  }
  await workout(alice, "2026-12-16T18:00:00Z", "2026-12-16T19:00:00Z");
  // Bob: one the week before, and one this week that was never finished.
  await workout(bob, "2026-12-13T18:00:00Z", "2026-12-13T19:00:00Z");
  await workout(bob, "2026-12-16T18:00:00Z", null);
});

afterAll(async () => {
  await deleteUser(alice);
  await deleteUser(bob);
});

describe("push_sends", () => {
  it("two runs at once and one an hour later send one weekly summary, to the account that trained", async () => {
    const sent: { to: string; tag: string }[] = [];
    const send: PushSender = async (s, p) => (sent.push({ to: s.endpoint, tag: JSON.parse(p).tag }), { ok: true });
    await Promise.all([runReminderJob(store, send, SUNDAY_EVENING), runReminderJob(store, send, SUNDAY_EVENING)]);
    await runReminderJob(store, send, new Date("2026-12-20T21:01:00Z"));
    const ours = sent.filter((s) => (Object.values(endpoints) as string[]).includes(s.to));
    expect(ours).toEqual([{ to: endpoints.alice, tag: "lift-summary-week-2026-12-19" }]);
  });

  it("one claim per account and key; released, it can be claimed again", async () => {
    expect(await store.claimSend(alice.id, "it")).toBe("new");
    expect(await store.claimSend(alice.id, "it")).toBe("taken");
    expect(await store.claimSend(bob.id, "it")).toBe("new");
    await store.releaseSend(alice.id, "it");
    expect(await store.claimSend(alice.id, "it")).toBe("new");
  });

  it("signed-in users cannot read or write it", async () => {
    expect((await alice.client.from("push_sends").select("key")).error?.code).toBe("42501");
    expect((await alice.client.from("push_sends").insert({ user_id: alice.id, key: "x" })).error?.code).toBe("42501");
  });
});

describe("the hourly pg_cron job", () => {
  it("is scheduled once, does nothing without its secrets and calls the app with them", () => {
    const run = spawnSync("npx", ["supabase", "db", "query", "--file", "tests/integration/reminderSchedule.sql"], { encoding: "utf8" });
    expect(run.stdout + run.stderr).toContain("all checks passed");
  });
});
