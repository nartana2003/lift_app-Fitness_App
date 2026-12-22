import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { applyReminderAction } from "../push/reminderAction";
import { runReminderJob, supabaseReminderStore } from "../push/reminderJob";
import { localParts, shiftDate } from "../push/schedule";
import type { PushSender } from "../push/send";

// QA for the 5-minute reminder timer: the real job and the real Supabase store
// on a fake database with a unique key on (user_id, due_at), run every 5
// minutes over days. Expected times come from scanning the wall clock, not
// from the code under test.
const MIN = 60_000;
const STEP = 5 * MIN;
const ms = (iso: string) => Date.parse(iso);

type Reply = { data: unknown; error: { code: string; message: string } | null };
type Planned = { user_id: string; date: string; status: string; reminder_time: string | null };
type Profile = { id: string; timezone: string; reminders: Record<string, unknown> };

function fakeDb(profile: Omit<Profile, "id">, planned: Omit<Planned, "user_id" | "status">[] = []) {
  const db = {
    profile: { id: "u1", ...profile } as Profile,
    planned: planned.map((p): Planned => ({ user_id: "u1", status: "planned", ...p })),
    claims: new Set<string>(),
    /** Return an error for a call to make it fail. */
    fail: (() => null) as (table: string, op: string, columns: string) => string | null,
  };
  const from = (table: string) => {
    let op = "select";
    let columns = "";
    let row: { user_id: string; due_at: string } | null = null;
    const eqs: Record<string, string> = {};
    let gte = "";
    let lte = "~";
    const run = (): Reply => {
      const code = db.fail(table, op, columns);
      if (code) return { data: null, error: { code, message: "failed" } };
      if (table === "push_subscriptions")
        return { data: [{ user_id: "u1", endpoint: "https://fcm.googleapis.com/fcm/send/1", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } }], error: null };
      if (table === "profiles") return { data: [structuredClone(db.profile)], error: null };
      if (table === "planned_days") {
        const rows = db.planned.filter((p) => p.status === eqs.status && p.date >= gte && p.date <= lte);
        return { data: rows.map((p) => (columns.includes("reminder_time") ? p : { user_id: p.user_id, date: p.date })), error: null };
      }
      const key = op === "insert" ? `${row!.user_id} ${ms(row!.due_at)}` : `${eqs.user_id} ${ms(eqs.due_at)}`;
      if (op === "delete") db.claims.delete(key);
      else if (db.claims.has(key)) return { data: null, error: { code: "23505", message: "duplicate" } };
      else db.claims.add(key);
      return { data: null, error: null };
    };
    const q = {
      select: (c: string) => ((columns = c), q),
      insert: (r: typeof row) => ((op = "insert"), (row = r), q),
      delete: () => ((op = "delete"), q),
      eq: (k: string, v: string) => ((eqs[k] = v), q),
      in: () => q,
      gte: (_: string, v: string) => ((gte = v), q),
      lte: (_: string, v: string) => ((lte = v), q),
      limit: () => q,
      then: (ok: (r: Reply) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db, store: supabaseReminderStore({ from } as unknown as SupabaseClient) };
}

type Fake = ReturnType<typeof fakeDb>;

/** Runs the job every 5 minutes in [from, to); returns when a push arrived. */
async function simulate(
  { store }: Fake,
  from: number,
  to: number,
  o: { before?: (t: number) => void; missed?: (t: number) => boolean; send?: (t: number) => ReturnType<PushSender>; jitter?: number } = {},
) {
  const sent: number[] = [];
  for (let t = from; t < to; t += STEP) {
    o.before?.(t);
    if (o.missed?.(t)) continue;
    const now = t + (o.jitter ?? 0);
    const send: PushSender = async () => (o.send ? o.send(t) : { ok: true as const });
    const r = await runReminderJob(store, send, new Date(now)).catch(() => null); // the route answers 500; the next run goes on
    for (let i = 0; i < (r?.sent ?? 0); i++) sent.push(now);
  }
  return sent;
}

/** First instant whose wall clock in `tz` is `date` `time`; in a DST gap, the time moved on by the gap. */
function wallInstant(date: string, time: string, tz: string): number {
  const want = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const start = ms(`${date}T00:00:00Z`) - 15 * 60 * MIN;
  let last = 0; // last instant before the wanted wall time
  for (let t = start; t < start + 52 * 60 * MIN; t += MIN) {
    const p = localParts(new Date(t), tz);
    if (p.date === date && p.minutes === want) return t;
    if (p.date < date || (p.date === date && p.minutes < want)) last = t;
    else break;
  }
  const p = localParts(new Date(last), tz);
  return last + ((p.date < date ? 24 * 60 : 0) + want - p.minutes) * MIN;
}

const iso = (ts: number[]) => ts.map((t) => new Date(t).toISOString());
/** The first 5-minute run at or after each instant. */
const nextRuns = (ts: number[], jitter = 0) => iso(ts.map((t) => Math.ceil((t - jitter) / STEP) * STEP + jitter));

const ALL = [0, 1, 2, 3, 4, 5, 6];

describe("every reminder once, at the first run after its time", () => {
  // Weeks around DST changes, plus zones with odd offsets or a midnight change.
  const cases: [string, string][] = [
    ["America/New_York", "2026-03-08"], ["America/New_York", "2026-11-01"],
    ["Europe/London", "2026-03-29"], ["Europe/London", "2026-10-25"],
    ["Australia/Lord_Howe", "2026-04-05"], ["Australia/Lord_Howe", "2026-10-04"],
    ["America/Santiago", "2026-04-05"], ["America/Santiago", "2026-09-06"],
    ["Africa/Cairo", "2026-04-24"], ["Africa/Cairo", "2026-10-30"],
    ["America/St_Johns", "2026-11-01"],
    ["Asia/Kolkata", "2026-12-31"], ["Asia/Kathmandu", "2028-02-29"], ["Pacific/Kiritimati", "2026-12-31"], ["Pacific/Pago_Pago", "2026-12-31"],
  ];
  const times = ["00:00", "00:03", "01:30", "02:30", "03:00", "12:01", "18:00", "23:30", "23:59"];
  it.each(cases)("%s around %s", async (timezone, day) => {
    for (const time of times) {
      const dates = [-2, -1, 0, 1, 2].map((n) => shiftDate(day, n));
      const due = dates.map((d) => wallInstant(d, time, timezone));
      const from = Math.floor(due[0] / STEP) * STEP - 2 * STEP;
      const to = due[4] + 90 * MIN;
      const fake = fakeDb({ timezone, reminders: { days: ALL, time } });
      expect(iso(await simulate(fake, from, to, { jitter: 1700 })), time).toEqual(nextRuns(due, 1700));
    }
  }, 60_000);

  it.each([["2026-04-05"], ["2026-09-27"]])("New Zealand, 02:30 on the DST change night (%s), as the app shows it", async (day) => {
    const timezone = "Pacific/Auckland";
    const due = wallInstant(day, "02:30", timezone);
    const fake = fakeDb({ timezone, reminders: { days: [0], time: "02:30" } });
    expect(iso(await simulate(fake, Math.floor(due / STEP) * STEP - 180 * MIN, due + 180 * MIN))).toEqual(nextRuns([due]));
  });

  it("weekday times and dates with their own time, two weeks", async () => {
    const timezone = "America/New_York";
    const fake = fakeDb(
      { timezone, reminders: { days: [1, 3], time: "18:00", dayTimes: { 3: "06:15" } } },
      [{ date: "2026-10-28", reminder_time: "21:40:00" }, { date: "2026-10-31", reminder_time: null }, { date: "2026-11-01", reminder_time: "23:55:00" }],
    );
    const due = [["2026-10-26", "18:00"], ["2026-10-28", "21:40"], ["2026-10-31", "18:00"], ["2026-11-01", "23:55"], ["2026-11-02", "18:00"], ["2026-11-04", "06:15"]];
    const got = await simulate(fake, ms("2026-10-25T12:00:00Z"), ms("2026-11-06T00:00:00Z"));
    expect(iso(got)).toEqual(nextRuns(due.map(([d, t]) => wallInstant(d, t, timezone))));
  });
});

describe("snooze and skip with the real button logic", () => {
  const act = (fake: Fake, at: string, action: "skip" | "snooze", date: string) => (t: number) => {
    if (t === ms(at)) fake.db.profile.reminders = applyReminderAction(fake.db.profile.reminders, action, date, new Date(t + 61_234));
  };
  it.each([15, 30, 60, 120])("snooze %i min across midnight: the reminder, then one snooze push", async (snoozeMin) => {
    const fake = fakeDb({ timezone: "UTC", reminders: { days: [1], time: "23:50", snoozeMin } });
    const got = await simulate(fake, ms("2026-10-26T20:00:00Z"), ms("2026-10-27T06:00:00Z"), { before: act(fake, "2026-10-26T23:55:00Z", "snooze", "2026-10-26") });
    expect(iso(got)).toEqual(nextRuns([ms("2026-10-26T23:50:00Z"), ms("2026-10-26T23:55:00Z") + 61_234 + snoozeMin * MIN]));
  });
  it("snooze twice in a row: one push for each end", async () => {
    const fake = fakeDb({ timezone: "UTC", reminders: { days: [1], time: "18:00", snoozeMin: 15 } });
    const one = act(fake, "2026-10-26T18:05:00Z", "snooze", "2026-10-26");
    const two = act(fake, "2026-10-26T18:30:00Z", "snooze", "2026-10-26");
    const got = await simulate(fake, ms("2026-10-26T17:00:00Z"), ms("2026-10-26T22:00:00Z"), { before: (t) => (one(t), two(t)) });
    expect(iso(got)).toEqual(["2026-10-26T18:00:00.000Z", "2026-10-26T18:25:00.000Z", "2026-10-26T18:50:00.000Z"]);
  });
  it("skip during a snooze silences it; next week is back", async () => {
    const fake = fakeDb({ timezone: "UTC", reminders: { days: [1], time: "18:00", snoozeMin: 60 } });
    const a = act(fake, "2026-10-26T18:05:00Z", "snooze", "2026-10-26");
    const b = act(fake, "2026-10-26T18:30:00Z", "skip", "2026-10-26");
    const got = await simulate(fake, ms("2026-10-26T17:00:00Z"), ms("2026-11-03T00:00:00Z"), { before: (t) => (a(t), b(t)) });
    expect(iso(got)).toEqual(["2026-10-26T18:00:00.000Z", "2026-11-02T18:00:00.000Z"]);
  });
});

describe("missed runs and temporary failures", () => {
  const MON = ms("2026-10-26T00:00:00Z");
  const user = () => fakeDb({ timezone: "America/New_York", reminders: { days: ALL, time: "06:00" } });
  it("up to 55 minutes of missed runs: still sent once, at the first run back", async () => {
    for (let gap = 5; gap <= 55; gap += 5) {
      const due = ms("2026-10-26T10:00:00Z");
      const got = await simulate(user(), MON, MON + 24 * 60 * MIN, { missed: (t) => t >= due && t < due + gap * MIN });
      expect(iso(got), `${gap}`).toEqual(iso([due + gap * MIN]));
    }
  });
  it.each(["push", "claim", "subscriptions"])("%s failing for the first runs: once, after it recovers", async (what) => {
    const fake = user();
    const due = ms("2026-10-26T10:00:00Z");
    let t0 = 0;
    const down = () => t0 >= due && t0 < due + 20 * MIN;
    const table = { claim: "reminder_sends", subscriptions: "push_subscriptions" }[what];
    fake.db.fail = (name) => (name === table && down() ? "57014" : null);
    const got = await simulate(fake, MON, MON + 24 * 60 * MIN, {
      before: (t) => (t0 = t),
      send: async () => (what === "push" && down() ? { ok: false, gone: false } : { ok: true }),
    });
    expect(iso(got)).toEqual(iso([due + 20 * MIN]));
  });
  // Planned day at 19:00 New York time (23:00Z); the user's default time is 06:00 (10:00Z).
  const planned = () => fakeDb({ timezone: "America/New_York", reminders: { days: [], time: "06:00" } }, [{ date: "2026-10-26", reminder_time: "19:00:00" }]);
  it("one failed profiles read does not send at the wrong hour (time zone lost)", async () => {
    const fake = planned();
    let t0 = 0;
    fake.db.fail = (name) => (name === "profiles" && t0 === ms("2026-10-26T19:00:00Z") ? "57014" : null);
    expect(iso(await simulate(fake, MON, MON + 28 * 60 * MIN, { before: (t) => (t0 = t) }))).toEqual(["2026-10-26T23:00:00.000Z"]);
  });
  it("one failed planned_days read does not send at the default time (own time lost)", async () => {
    const fake = planned();
    let t0 = 0;
    fake.db.fail = (name, _op, columns) => (name === "planned_days" && columns.includes("reminder_time") && t0 === ms("2026-10-26T10:00:00Z") ? "57014" : null);
    expect(iso(await simulate(fake, MON, MON + 28 * 60 * MIN, { before: (t) => (t0 = t) }))).toEqual(["2026-10-26T23:00:00.000Z"]);
  });
  it("without the reminder_time column (42703) reminders still go out at the default time", async () => {
    const fake = planned();
    fake.db.fail = (name, _op, columns) => (name === "planned_days" && columns.includes("reminder_time") ? "42703" : null);
    expect(iso(await simulate(fake, MON, MON + 28 * 60 * MIN))).toEqual(["2026-10-26T10:00:00.000Z"]);
  });
});
