import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { dayKey } from "../../progress";
import { parsePeriod } from "../../summary";
import type { PushSub } from "../endpoint";
import { runReminderJob, supabaseReminderStore, type ReminderStore, type ReminderTarget } from "../reminderJob";
import type { PushSender } from "../send";
import { savedWeekStart, summariesDue, summaryPayload, SUMMARY_TTL_SEC } from "../summaryPush";

const at = (iso: string) => new Date(iso);
const kinds = (iso: string, tz = "UTC") => summariesDue(at(iso), tz).map((s) => s.kind);
const SUNDAY = "2026-12-20";

describe("summariesDue", () => {
  it("weekly: Sunday from 20:00, for an hour, on no other day", () => {
    expect(kinds(`${SUNDAY}T19:59:59Z`)).toEqual([]);
    expect(kinds(`${SUNDAY}T20:00:00Z`)).toEqual(["week"]);
    expect(kinds(`${SUNDAY}T20:59:59Z`)).toEqual(["week"]);
    expect(kinds(`${SUNDAY}T21:00:00Z`)).toEqual([]);
    for (const d of ["14", "15", "16", "17", "18", "19", "21"]) expect(kinds(`2026-12-${d}T20:01:00Z`), d).toEqual([]);
  });

  it("monthly: the last day of the month, whatever its length", () => {
    for (const d of ["2026-12-31", "2026-09-30", "2027-02-28", "2028-02-29"]) expect(kinds(`${d}T20:01:00Z`), d).toContain("month");
    for (const d of ["2026-12-30", "2028-02-28", "2027-01-01"]) expect(kinds(`${d}T20:01:00Z`), d).toEqual([]);
  });

  it("both when the month ends on a Sunday", () => {
    expect(kinds("2027-01-31T20:01:00Z")).toEqual(["week", "month"]);
  });

  it("uses the user's own evening and dates", () => {
    expect(kinds(`${SUNDAY}T20:01:00Z`, "America/New_York")).toEqual([]);
    // Monday 01:01 UTC is Sunday 20:01 in New York.
    expect(summariesDue(at("2026-12-21T01:01:00Z"), "America/New_York")).toEqual([
      { kind: "week", date: "2026-12-19", claimAt: "2026-12-20T20:00:00.000001Z", from: at("2026-12-14T05:00:00Z"), to: at("2026-12-21T05:00:00Z") },
    ]);
    // 30 April ends earlier in Auckland than in UTC.
    expect(summariesDue(at("2026-04-30T08:01:00Z"), "Pacific/Auckland")).toEqual([
      { kind: "month", date: "2026-04-30", claimAt: "2026-04-30T20:00:00.000002Z", from: at("2026-03-31T11:00:00Z"), to: at("2026-04-30T12:00:00Z") },
    ]);
  });

  it("a week with a clock change still runs midnight to midnight", () => {
    // Berlin leaves summer time on Sunday 25 Oct 2026: 20:00 is 19:00 UTC.
    expect(kinds("2026-10-25T18:30:00Z", "Europe/Berlin")).toEqual([]);
    expect(summariesDue(at("2026-10-25T19:01:00Z"), "Europe/Berlin")[0]).toMatchObject({ from: at("2026-10-18T22:00:00Z"), to: at("2026-10-25T23:00:00Z") });
  });
});

describe("week start", () => {
  it("Sunday: last Sunday to yesterday, with the same link and claim", () => {
    const [monday] = summariesDue(at(`${SUNDAY}T20:01:00Z`), "UTC");
    const [sunday] = summariesDue(at(`${SUNDAY}T20:01:00Z`), "UTC", 60, 0);
    expect(sunday).toEqual({ ...monday, from: at("2026-12-13T00:00:00Z"), to: at("2026-12-20T00:00:00Z") });
    expect(monday).toMatchObject({ from: at("2026-12-14T00:00:00Z"), to: at("2026-12-21T00:00:00Z") });
  });

  it("leaves the month alone", () => {
    expect(summariesDue(at("2026-12-31T20:01:00Z"), "UTC", 60, 0)).toEqual(summariesDue(at("2026-12-31T20:01:00Z"), "UTC"));
  });

  it("is Monday unless the stored reminders say Sunday", () => {
    expect(savedWeekStart({ days: [1], weekStart: 0 })).toBe(0);
    for (const r of [null, undefined, {}, [], "x", { weekStart: 1 }, { weekStart: "0" }, { weekStart: null }]) expect(savedWeekStart(r)).toBe(1);
  });
});

describe("summaryPayload", () => {
  it("says which summary is ready and links to it", () => {
    expect(summaryPayload({ kind: "week", date: "2026-12-19" })).toEqual({
      title: "Lift",
      body: "Your weekly summary is ready",
      url: "/progress/summary?view=week&date=2026-12-19",
      tag: "lift-summary-week-2026-12-19",
      kind: "summary",
    });
    expect(summaryPayload({ kind: "month", date: "2026-12-31" })).toMatchObject({
      body: "Your monthly summary is ready",
      url: "/progress/summary?view=month&date=2026-12-31",
    });
  });

  it("the link opens the week that ends that weekend, for both week start settings, also when tapped later", () => {
    const now = new Date(2026, 11, 22, 9);
    const opened = (weekStart: 0 | 1) => dayKey(parsePeriod("week", "2026-12-19", weekStart, now)!);
    expect(opened(1)).toBe("2026-12-14"); // Monday 14 to Sunday 20
    expect(opened(0)).toBe("2026-12-13"); // Sunday 13 to Saturday 19
    expect(dayKey(parsePeriod("month", "2026-12-31", 1, new Date(2027, 0, 2))!)).toBe("2026-12-01");
  });
});

describe("runReminderJob: summaries", () => {
  const sub = (n: number): PushSub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } });
  const NOW = at(`${SUNDAY}T20:00:02Z`);
  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

  /** A store that remembers claims like reminder_sends does; `workouts` are start times. */
  function setup(o: { target?: Partial<ReminderTarget>; workouts?: string[]; store?: Partial<ReminderStore>; send?: PushSender } = {}) {
    const claims = new Set<string>();
    const sent: { tag: string; ttl?: number; to: string }[] = [];
    const target: ReminderTarget = { userId: "u1", timezone: "UTC", reminders: null, gymDates: [], subscriptions: [sub(1)], ...o.target };
    const workouts = o.workouts ?? [`${SUNDAY}T09:00:00Z`];
    const store: ReminderStore = {
      loadTargets: async () => [target],
      removeSubscription: async () => {},
      claim: async (u, k) => !claims.has(`${u} ${k}`) && !!claims.add(`${u} ${k}`),
      release: async (u, k) => void claims.delete(`${u} ${k}`),
      hasWorkout: async (_u, from, to) => workouts.some((w) => at(w) >= from && at(w) < to),
      ...o.store,
    };
    const send: PushSender = async (s, p, ttl) => {
      const res = o.send ? await o.send(s, p, ttl) : { ok: true as const };
      if (res.ok) sent.push({ tag: JSON.parse(p).tag, ttl, to: s.endpoint });
      return res;
    };
    const run = (now: Date = NOW) => runReminderJob(store, send, now);
    /** Every 5 minutes for three hours, like the timer. */
    const evening = async (from: Date = NOW) => {
      for (let m = 0; m < 180; m += 5) await run(new Date(from.getTime() + m * 60_000));
    };
    return { sent, target, workouts, run, evening, tags: () => sent.map((s) => s.tag) };
  }

  it("the weekly summary goes to every device once, over a whole evening of overlapping runs", async () => {
    const { sent, run, evening } = setup({ target: { subscriptions: [sub(1), sub(2)] } });
    await Promise.all([run(), run()]);
    await evening();
    expect(sent).toEqual([1, 2].map((n) => ({ tag: "lift-summary-week-2026-12-19", ttl: SUMMARY_TTL_SEC, to: sub(n).endpoint })));
  });

  it("nothing for a week or month without a workout", async () => {
    const week = setup({ workouts: ["2026-12-13T09:00:00Z", "2026-12-21T09:00:00Z"] });
    expect(await week.run()).toMatchObject({ due: 0, sent: 0 });
    await week.evening();
    const month = setup({ workouts: ["2026-11-30T09:00:00Z"] });
    await month.evening(at("2026-12-31T20:00:00Z"));
    expect([...week.sent, ...month.sent]).toEqual([]);
  });

  it("the first workout of the week, finished just after 20:00, still gets its summary", async () => {
    const { sent, workouts, run } = setup({ workouts: [] });
    await run();
    workouts.push(`${SUNDAY}T19:30:00Z`);
    await run(minutes(20));
    expect(sent).toHaveLength(1);
  });

  it("a month ending on a Sunday: both summaries and the 20:00 gym reminder, each once", async () => {
    const { run, evening, tags } = setup({ workouts: ["2027-01-31T09:00:00Z"], target: { reminders: { days: [0], time: "20:00" } } });
    expect(await run(at("2027-01-31T20:00:00Z"))).toMatchObject({ due: 3, sent: 3 });
    await evening(at("2027-01-31T20:00:00Z"));
    expect(tags()).toEqual(["lift-reminder-2027-01-31", "lift-summary-week-2027-01-30", "lift-summary-month-2027-01-31"]);
  });

  it("changing time zone that evening does not send it again", async () => {
    const { sent, target, evening } = setup({ target: { timezone: "Europe/Berlin" } });
    await evening(at(`${SUNDAY}T19:00:00Z`));
    target.timezone = "America/New_York";
    await evening(at("2026-12-21T01:00:00Z"));
    expect(sent).toHaveLength(1);
  });

  it("nothing delivered: a later run tries again, then stops", async () => {
    let up = false;
    const { sent, run, evening } = setup({ send: async () => (up ? { ok: true } : { ok: false, gone: false }) });
    expect(await run()).toMatchObject({ sent: 0, failed: 1 });
    up = true;
    await evening(minutes(5));
    expect(sent).toHaveLength(1);
  });

  it("a device reported gone by the reminder is not tried again for the summary", async () => {
    const { run, tags } = setup({
      target: { subscriptions: [sub(1), sub(2)], reminders: { days: [0], time: "20:00" } },
      send: async (s) => (s.endpoint === sub(1).endpoint ? { ok: false, gone: true } : { ok: true }),
    });
    expect(await run()).toEqual({ users: 1, due: 2, sent: 2, failed: 1, removed: 1 });
    expect(tags()).toEqual(["lift-reminder-2026-12-20", "lift-summary-week-2026-12-19"]);
  });

  it("workouts that cannot be read do not stop the gym reminder", async () => {
    const { run, tags } = setup({
      target: { reminders: { days: [0], time: "20:00" } },
      store: { hasWorkout: async () => Promise.reject(new Error("offline")) },
    });
    expect(await run()).toMatchObject({ due: 1, sent: 1, failed: 0 });
    expect(tags()).toEqual(["lift-reminder-2026-12-20"]);
  });

  it("a summary that cannot be claimed is not sent", async () => {
    const { sent, run } = setup({ store: { claim: async () => Promise.reject(new Error("offline")) } });
    expect(await run()).toMatchObject({ due: 1, sent: 0, failed: 1 });
    expect(sent).toEqual([]);
  });
});

describe("supabaseReminderStore.hasWorkout", () => {
  const store = (reply: { data: unknown; error: unknown }, calls: unknown[][] = []) => {
    const q: Record<string, unknown> = { then: (ok: (r: unknown) => unknown) => Promise.resolve(reply).then(ok) };
    for (const m of ["select", "eq", "not", "gte", "lt", "limit"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
    return supabaseReminderStore({ from: (t: string) => (calls.push(["from", t]), q) } as unknown as SupabaseClient);
  };
  const from = at("2026-12-14T00:00:00Z");
  const to = at("2026-12-21T00:00:00Z");

  it("looks for one finished workout of the user in the period", async () => {
    const calls: unknown[][] = [];
    expect(await store({ data: [{ id: "w" }], error: null }, calls).hasWorkout!("u1", from, to)).toBe(true);
    expect(calls).toEqual(
      expect.arrayContaining([["from", "workouts"], ["eq", "user_id", "u1"], ["not", "ended_at", "is", null], ["gte", "started_at", from.toISOString()], ["lt", "started_at", to.toISOString()]]),
    );
    expect(await store({ data: [], error: null }).hasWorkout!("u1", from, to)).toBe(false);
  });

  it("throws when the workouts cannot be read", async () => {
    await expect(store({ data: null, error: { code: "57014" } }).hasWorkout!("u1", from, to)).rejects.toThrow("workouts unavailable");
  });
});
