import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { handleReminderCron, MAX_SENDS_PER_RUN, runReminderJob, supabaseReminderStore, type ReminderStore, type ReminderTarget } from "../reminderJob";
import type { PushSender } from "../send";
import type { PushSub } from "../endpoint";

// Mocked store and sender only: no Supabase project, no real push.

const P256 = "B" + "A".repeat(86);
const AUTH = "a".repeat(22);
const sub = (n: number): PushSub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: P256, auth: AUTH } });
const NOW = new Date("2026-10-26T18:05:00Z"); // Monday

const target = (o: Partial<ReminderTarget> = {}): ReminderTarget => ({
  userId: "u1",
  timezone: "UTC",
  reminders: { days: [1], time: "18:00" },
  gymDates: [],
  subscriptions: [sub(1)],
  ...o,
});

function memStore(targets: ReminderTarget[]) {
  const removed: string[] = [];
  const claims = new Set<string>();
  const store: ReminderStore = {
    loadTargets: async () => targets,
    removeSubscription: async (e) => void removed.push(e),
    claim: async (u, at) => !claims.has(`${u} ${at}`) && !!claims.add(`${u} ${at}`),
    release: async (u, at) => void claims.delete(`${u} ${at}`),
  };
  return { store, removed, claims };
}

describe("runReminderJob", () => {
  it("sends the reminder to every subscription of a due user only", async () => {
    const { store } = memStore([
      target({ subscriptions: [sub(1), sub(2)] }),
      target({ userId: "u2", reminders: { days: [2], time: "18:00" }, subscriptions: [sub(3)] }),
    ]);
    const sent: { endpoint: string; payload: unknown }[] = [];
    const send: PushSender = async (s, p) => {
      sent.push({ endpoint: s.endpoint, payload: JSON.parse(p) });
      return { ok: true };
    };
    expect(await runReminderJob(store, send, NOW)).toEqual({ users: 2, due: 1, sent: 2, failed: 0, removed: 0 });
    expect(sent.map((s) => s.endpoint)).toEqual([sub(1).endpoint, sub(2).endpoint]);
    expect(sent[0].payload).toMatchObject({ title: "Lift", tag: "lift-reminder-2026-10-26", url: "/" });
  });

  it("uses marked gym dates", async () => {
    const { store } = memStore([target({ reminders: { days: [], time: "18:00" }, gymDates: ["2026-10-26"] })]);
    expect((await runReminderJob(store, async () => ({ ok: true }), NOW)).sent).toBe(1);
  });

  it("removes gone subscriptions and counts failures; a throwing sender does not stop the run", async () => {
    const { store, removed } = memStore([target({ subscriptions: [sub(1), sub(2), sub(3)] })]);
    const send: PushSender = async (s) => {
      if (s.endpoint.endsWith("/1")) return { ok: false, gone: true };
      if (s.endpoint.endsWith("/2")) throw new Error("network");
      return { ok: true };
    };
    expect(await runReminderJob(store, send, NOW)).toEqual({ users: 1, due: 1, sent: 1, failed: 2, removed: 1 });
    expect(removed).toEqual([sub(1).endpoint]);
  });

  it("caps sends per run", async () => {
    const subs = Array.from({ length: MAX_SENDS_PER_RUN + 5 }, (_, i) => sub(i));
    const { store } = memStore([target({ subscriptions: subs })]);
    const send = vi.fn<PushSender>(async () => ({ ok: true }));
    await runReminderJob(store, send, NOW);
    expect(send).toHaveBeenCalledTimes(MAX_SENDS_PER_RUN);
  });
});

describe("runReminderJob sends each reminder once (a run every 5 minutes)", () => {
  const at = (hhmm: string) => new Date(`2026-10-26T${hhmm}:00Z`);
  /** One run every 5 minutes for `hours`; the times ("HH:MM") something was sent. */
  async function runAll(store: ReminderStore, send: PushSender, from: string, hours: number) {
    const sentAt: string[] = [];
    for (let m = 0; m < hours * 60; m += 5) {
      const now = new Date(at(from).getTime() + m * 60_000);
      if ((await runReminderJob(store, send, now)).sent > 0) sentAt.push(now.toISOString().slice(11, 16));
    }
    return sentAt;
  }
  const ok: PushSender = async () => ({ ok: true });

  it("sends at the reminder time and not again; the later runs count nothing as due", async () => {
    const { store, claims } = memStore([target()]);
    expect(await runAll(store, ok, "17:00", 3)).toEqual(["18:00"]);
    expect([...claims]).toEqual(["u1 2026-10-26T18:00:00.000Z"]);
    expect(await runReminderJob(store, ok, at("18:10"))).toEqual({ users: 1, due: 0, sent: 0, failed: 0, removed: 0 });
  });

  it("a run 55 minutes late still sends once", async () => {
    const { store } = memStore([target()]);
    expect(await runAll(store, ok, "18:55", 1)).toEqual(["18:55"]);
  });

  it("two overlapping runs send once", async () => {
    const { store } = memStore([target()]);
    const runs = await Promise.all([runReminderJob(store, ok, NOW), runReminderJob(store, ok, NOW)]);
    expect(runs.map((r) => r.sent).sort()).toEqual([0, 1]);
  });

  it("a time changed to later the same day sends again at the new time", async () => {
    const t = target();
    const { store } = memStore([t]);
    expect(await runAll(store, ok, "18:00", 0.25)).toEqual(["18:00"]);
    t.reminders = { days: [1], time: "18:30" };
    expect(await runAll(store, ok, "18:15", 2)).toEqual(["18:30"]);
  });

  it("a snooze tapped after the reminder sends once more, when it ends", async () => {
    const t = target();
    const { store, claims } = memStore([t]);
    expect(await runAll(store, ok, "18:00", 0.25)).toEqual(["18:00"]);
    t.reminders = { days: [1], time: "18:00", snoozedUntil: "2026-10-26T18:21:30.250Z" };
    expect(await runAll(store, ok, "18:10", 2)).toEqual(["18:25"]);
    expect([...claims]).toContain("u1 2026-10-26T18:21:30.250Z");
  });

  it("a snooze that ended just before a gym reminder does not delay it", async () => {
    const { store } = memStore([target({ reminders: { days: [1], time: "18:00", snoozedUntil: "2026-10-26T17:50:00Z" } })]);
    expect(await runAll(store, ok, "17:00", 3)).toEqual(["17:50", "18:00"]);
  });

  it("retries after a temporary failure of every device, then stops", async () => {
    const { store, claims } = memStore([target({ subscriptions: [sub(1), sub(2)] })]);
    const send = vi.fn<PushSender>(async () => ({ ok: true }));
    send.mockResolvedValueOnce({ ok: false, gone: false }).mockRejectedValueOnce(new Error("network"));
    expect(await runReminderJob(store, send, at("18:00"))).toMatchObject({ due: 1, sent: 0, failed: 2 });
    expect(claims.size).toBe(0);
    expect(await runAll(store, send, "18:05", 1)).toEqual(["18:05"]);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("does not repeat a reminder that reached one device", async () => {
    const { store } = memStore([target({ subscriptions: [sub(1), sub(2)] })]);
    const send = vi.fn<PushSender>(async (s) => (s.endpoint.endsWith("/1") ? { ok: false, gone: false } : { ok: true }));
    expect(await runAll(store, send, "18:00", 1)).toEqual(["18:00"]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not retry when every device is gone, but does when one only failed", async () => {
    const gone = memStore([target()]);
    await runReminderJob(gone.store, async () => ({ ok: false, gone: true }), NOW);
    expect(gone.claims.size).toBe(1);
    const mixed = memStore([target({ subscriptions: [sub(1), sub(2)] })]);
    await runReminderJob(mixed.store, async (s) => ({ ok: false, gone: s.endpoint.endsWith("/1") }), NOW);
    expect(mixed.claims.size).toBe(0);
  });

  it("a claim error skips that user without sending, and the others still get theirs", async () => {
    const { store } = memStore([target(), target({ userId: "u2", subscriptions: [sub(2)] })]);
    const claim = store.claim;
    store.claim = async (u, d) => (u === "u1" ? Promise.reject(new Error("db")) : claim(u, d));
    const send = vi.fn(ok);
    expect(await runReminderJob(store, send, NOW)).toEqual({ users: 2, due: 2, sent: 1, failed: 1, removed: 0 });
    expect(send.mock.calls.map((c) => c[0].endpoint)).toEqual([sub(2).endpoint]);
  });

  it("a release error does not stop the other users", async () => {
    const { store } = memStore([target(), target({ userId: "u2", subscriptions: [sub(2)] })]);
    store.release = async () => Promise.reject(new Error("db"));
    const send: PushSender = async (s) => (s.endpoint.endsWith("/1") ? { ok: false, gone: false } : { ok: true });
    expect(await runReminderJob(store, send, NOW)).toMatchObject({ due: 2, sent: 1, failed: 1 });
  });

  it("the send cap leaves no unsent reminder claimed, and the next run goes on from there", async () => {
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => sub(from + i));
    const { store, claims } = memStore([
      target({ subscriptions: many(0, MAX_SENDS_PER_RUN - 1) }),
      target({ userId: "u2", subscriptions: many(10_000, 2) }),
      target({ userId: "u3", subscriptions: many(20_000, 1) }),
    ]);
    // u2's first device fails, then the cap is reached before its second.
    const send = vi.fn<PushSender>(async (s) => (s.endpoint.endsWith("/10000") ? { ok: false, gone: false } : { ok: true }));
    await runReminderJob(store, send, NOW);
    expect(send).toHaveBeenCalledTimes(MAX_SENDS_PER_RUN);
    expect([...claims].map((c) => c.slice(0, 2))).toEqual(["u1"]);
    expect(await runReminderJob(store, send, at("18:10"))).toMatchObject({ due: 2, sent: 2, failed: 1 });
  });
});

describe("handleReminderCron", () => {
  const SECRET = "cron-secret-for-tests";
  const ENV = {
    CRON_SECRET: SECRET,
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "pub",
    VAPID_PRIVATE_KEY: "priv",
    VAPID_SUBJECT: "mailto:a@b.c",
  };
  const req = (auth?: string) => new Request("http://localhost/api/cron/reminders", auth ? { headers: { authorization: auth } } : undefined);
  const deps = (env: Record<string, string> = ENV) => {
    const store = vi.fn(() => memStore([target()]).store);
    const send = vi.fn(() => (async () => ({ ok: true })) as PushSender);
    return { env, store, send, now: () => NOW };
  };

  it("401 without the bearer secret, before touching anything", async () => {
    for (const a of [undefined, "Bearer wrong", SECRET]) {
      const d = deps();
      const res = await handleReminderCron(req(a), d);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
      expect(d.store).not.toHaveBeenCalled();
    }
    const d = deps({ ...ENV, CRON_SECRET: "" });
    expect((await handleReminderCron(req("Bearer "), d)).status).toBe(401);
  });

  it("503 unavailable when VAPID or the service-role key is missing", async () => {
    for (const drop of ["VAPID_PRIVATE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_VAPID_PUBLIC_KEY"]) {
      const env: Record<string, string> = { ...ENV };
      delete env[drop];
      const d = deps(env);
      const res = await handleReminderCron(req(`Bearer ${SECRET}`), d);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ unavailable: true });
      expect(d.store).not.toHaveBeenCalled();
    }
  });

  it("runs the job and returns counts; a store failure is a plain 500", async () => {
    const res = await handleReminderCron(req(`Bearer ${SECRET}`), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ users: 1, due: 1, sent: 1, failed: 0, removed: 0 });

    const d = deps();
    d.store.mockReturnValue({ ...memStore([]).store, loadTargets: async () => Promise.reject(new Error("db down: secret detail")) });
    const bad = await handleReminderCron(req(`Bearer ${SECRET}`), d);
    expect(bad.status).toBe(500);
    expect(await bad.text()).not.toContain("secret detail");
  });
});

describe("supabaseReminderStore (fake admin client)", () => {
  type Q = { table: string; filters: string[] };
  function fakeAdmin(data: Record<string, unknown[]>) {
    const log: Q[] = [];
    const deleted: string[] = [];
    const from = (table: string) => {
      const q: Q = { table, filters: [] };
      log.push(q);
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "in", "eq", "gte", "lte", "limit"]) {
        chain[m] = (...args: unknown[]) => {
          q.filters.push(`${m}:${JSON.stringify(args)}`);
          return chain;
        };
      }
      chain.delete = () => ({
        eq: async (_c: string, v: string) => {
          deleted.push(v);
          return { error: null };
        },
      });
      chain.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: data[table] ?? [], error: null }).then(ok);
      return chain;
    };
    return { client: { from } as unknown as SupabaseClient, log, deleted };
  }

  it("groups valid subscriptions by user with profile and planned dates", async () => {
    const { client, log } = fakeAdmin({
      push_subscriptions: [
        { user_id: "u1", endpoint: sub(1).endpoint, keys: sub(1).keys },
        { user_id: "u1", endpoint: "https://evil.example/x", keys: sub(1).keys },
        { user_id: "u2", endpoint: sub(2).endpoint, keys: { p256dh: "bad", auth: AUTH } },
      ],
      profiles: [{ id: "u1", timezone: "Europe/Berlin", reminders: { days: [1] } }],
      planned_days: [{ user_id: "u1", date: "2026-10-27" }],
    });
    const targets = await supabaseReminderStore(client).loadTargets(NOW);
    expect(targets).toEqual([
      { userId: "u1", timezone: "Europe/Berlin", reminders: { days: [1] }, gymDates: ["2026-10-27"], dateTimes: {}, subscriptions: [sub(1)] },
    ]);
    const planned = log.find((q) => q.table === "planned_days")!;
    expect(planned.filters).toContain('eq:["status","planned"]');
    expect(planned.filters).toContain('gte:["date","2026-10-24"]');
    expect(planned.filters).toContain('lte:["date","2026-10-28"]');
  });

  it("no subscriptions, no further queries", async () => {
    const { client, log } = fakeAdmin({});
    expect(await supabaseReminderStore(client).loadTargets(NOW)).toEqual([]);
    expect(log.map((q) => q.table)).toEqual(["push_subscriptions"]);
  });

  it("removes by endpoint", async () => {
    const { client, deleted } = fakeAdmin({});
    await supabaseReminderStore(client).removeSubscription(sub(1).endpoint);
    expect(deleted).toEqual([sub(1).endpoint]);
  });
});

describe("supabaseReminderStore claims (fake admin client)", () => {
  const DUE = "2026-10-26T18:00:00.000Z";
  function fakeSends(code?: string) {
    const calls: unknown[] = [];
    const result = { error: code === undefined ? null : { code, message: "secret detail" } };
    const from = (table: string) => ({
      insert: async (row: unknown) => (calls.push([table, "insert", row]), result),
      delete: () => ({
        eq: (a: string, av: string) => ({ eq: async (b: string, bv: string) => (calls.push([table, "delete", { [a]: av, [b]: bv }]), result) }),
      }),
    });
    return { store: supabaseReminderStore({ from } as unknown as SupabaseClient), calls };
  }

  it("inserts and deletes the row for that user and time", async () => {
    const { store, calls } = fakeSends();
    expect(await store.claim("u1", DUE)).toBe(true);
    await store.release("u1", DUE);
    const row = { user_id: "u1", due_at: DUE };
    expect(calls).toEqual([["reminder_sends", "insert", row], ["reminder_sends", "delete", row]]);
  });

  it("an existing row means it was already sent", async () => {
    expect(await fakeSends("23505").store.claim("u1", DUE)).toBe(false);
  });

  it.each(["42P01", "PGRST205"])("without the table (%s) reminders are still sent", async (code) => {
    const { store } = fakeSends(code);
    expect(await store.claim("u1", DUE)).toBe(true);
    await expect(store.release("u1", DUE)).resolves.toBeUndefined();
  });

  it.each(["42501", ""])("any other error (%j) is thrown", async (code) => {
    const { store } = fakeSends(code);
    await expect(store.claim("u1", DUE)).rejects.toThrow("claim failed");
    await expect(store.release("u1", DUE)).rejects.toThrow("release failed");
  });
});
