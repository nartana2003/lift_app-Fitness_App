import { describe, expect, it, vi } from "vitest";
import { actionSigner, handleReminderCron, runReminderJob, type ReminderStore, type ReminderTarget } from "../reminderJob";
import { verifyActionToken } from "../reminderAction";
import type { PushSender } from "../send";
import type { PushSub } from "../endpoint";
import { noSends } from "./fakeStore";

// Skip / Snooze buttons on the planned-day reminder. Mocked store and sender only.

const P256 = "B" + "A".repeat(86);
const AUTH = "a".repeat(22);
const sub = (n: number): PushSub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: P256, auth: AUTH } });
const SECRET = "cron-secret-for-tests";
const THU = new Date("2026-10-29T18:05:00Z"); // Thursday

const target = (o: Partial<ReminderTarget> = {}): ReminderTarget => ({
  userId: "u1",
  timezone: "UTC",
  reminders: { days: [4], time: "18:00", snoozeMin: 30 },
  gymDates: [],
  subscriptions: [sub(1)],
  ...o,
});
const store = (targets: ReminderTarget[]): ReminderStore => ({ ...noSends, loadTargets: async () => targets, removeSubscription: async () => {} });
const capture = () => {
  const sent: { endpoint: string; payload: Record<string, unknown> }[] = [];
  const send: PushSender = async (s, p) => (sent.push({ endpoint: s.endpoint, payload: JSON.parse(p) }), { ok: true });
  return { sent, send };
};

describe("runReminderJob with extras", () => {
  it("without extras nothing changes: gym reminder only, no buttons", async () => {
    const { sent, send } = capture();
    expect(await runReminderJob(store([target()]), send, THU)).toEqual({ users: 1, due: 1, sent: 1, failed: 0, removed: 0 });
    expect(sent[0].payload).toEqual({ title: "Lift", body: "Gym day today. Your workout is ready when you are.", url: "/", tag: "lift-reminder-2026-10-29", kind: "reminder" });
  });

  it("puts Skip today / Snooze buttons and a signed token on the planned-day reminder", async () => {
    const { sent, send } = capture();
    const r = await runReminderJob(store([target()]), send, THU, 60, { signAction: actionSigner(SECRET, THU) });
    expect(r).toEqual({ users: 1, due: 1, sent: 1, failed: 0, removed: 0 });
    const gym = sent[0].payload;
    expect(gym.tag).toBe("lift-reminder-2026-10-29");
    expect(gym.actions).toEqual([
      { action: "skip", title: "Skip today" },
      { action: "snooze", title: "Snooze 30 min" },
    ]);
    expect(verifyActionToken(gym.token, SECRET, THU)).toMatchObject({ u: "u1", d: "2026-10-29" });
  });

  it("stored settings with the removed behindNudge key: Thursday sends the planned-day reminder and no nudge", async () => {
    const { sent, send } = capture();
    const old = target({ reminders: { days: [4], time: "18:00", behindNudge: true, smart: true, snoozeMin: 30 } });
    const r = await runReminderJob(store([old]), send, THU, 60, { signAction: actionSigner(SECRET, THU) });
    expect(r).toEqual({ users: 1, due: 1, sent: 1, failed: 0, removed: 0 });
    expect(sent.map((s) => s.payload.tag)).toEqual(["lift-reminder-2026-10-29"]);
    expect(sent[0].payload.body).toBe("Gym day today. Your workout is ready when you are.");
    expect(JSON.stringify(sent)).not.toMatch(/behind/i);
  });

  it("a subscription reported gone is removed and counted once", async () => {
    const removed: string[] = [];
    const st: ReminderStore = { ...noSends, loadTargets: async () => [target({ subscriptions: [sub(1), sub(2)] })], removeSubscription: async (e) => void removed.push(e) };
    const send = vi.fn<PushSender>(async (s) => (s.endpoint.endsWith("/1") ? { ok: false, gone: true } : { ok: true }));
    const r = await runReminderJob(st, send, THU, 60, { signAction: actionSigner(SECRET, THU) });
    expect(r).toEqual({ users: 1, due: 1, sent: 1, failed: 1, removed: 1 });
    expect(removed).toEqual([sub(1).endpoint]);
  });
});

describe("handleReminderCron extras", () => {
  const ENV = {
    CRON_SECRET: SECRET,
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "pub",
    VAPID_PRIVATE_KEY: "priv",
    VAPID_SUBJECT: "mailto:a@b.c",
  };
  const req = (auth?: string) => new Request("http://localhost/api/cron/reminders", auth ? { headers: { authorization: auth } } : undefined);

  it("passes extras to the job, and never builds them before the secret check", async () => {
    const extras = vi.fn(() => ({ signAction: actionSigner(SECRET, THU) }));
    const deps = { env: ENV, store: () => store([target()]), send: () => capture().send, now: () => THU, extras };
    expect((await handleReminderCron(req("Bearer wrong"), deps)).status).toBe(401);
    expect(extras).not.toHaveBeenCalled();
    const res = await handleReminderCron(req(`Bearer ${SECRET}`), deps);
    expect(extras).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ users: 1, due: 1, sent: 1, failed: 0, removed: 0 });
  });
});
