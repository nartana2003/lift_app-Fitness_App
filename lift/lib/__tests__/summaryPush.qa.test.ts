// QA: tries to break the summary push (send once, time zones, DST, gym reminders unchanged).
import { describe, expect, it } from "vitest";
import type { PushSub } from "../push/endpoint";
import { runReminderJob, type ReminderStore, type ReminderTarget } from "../push/reminderJob";
import { localParts, shiftDate } from "../push/schedule";
import type { PushSender } from "../push/send";
import { summariesDue } from "../push/summaryPush";
import { inPeriod, parsePeriod, shiftPeriod, type WeekStart } from "../summary";

const sub = (n: number): PushSub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } });
const target = (o: Partial<ReminderTarget> = {}): ReminderTarget => ({ userId: "u1", timezone: "UTC", reminders: null, gymDates: [], subscriptions: [sub(1)], ...o });
const SUN = Date.parse("2026-12-20T20:00:00Z");
const MIN = 60_000;

function harness(targets: ReminderTarget[], o: { has?: ReminderStore["hasWorkout"]; send?: PushSender } = {}) {
  const claims = new Set<string>();
  const sent: { user: string; tag: string; payload: string; at: number }[] = [];
  let clock = 0;
  const store: ReminderStore = {
    loadTargets: async () => targets,
    removeSubscription: async () => {},
    claim: async (u, k) => !claims.has(`${u} ${k}`) && !!claims.add(`${u} ${k}`),
    release: async (u, k) => void claims.delete(`${u} ${k}`),
    hasWorkout: o.has ?? (async () => true),
  };
  const send: PushSender = async (s, p, ttl) => {
    const res = o.send ? await o.send(s, p, ttl) : { ok: true as const };
    if (res.ok) sent.push({ user: s.endpoint, tag: JSON.parse(p).tag, payload: p, at: clock });
    return res;
  };
  const run = (ms: number) => ((clock = ms), runReminderJob(store, send, new Date(ms)));
  return { run, sent, claims };
}

const ZONES = [
  "UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Santiago", "America/Havana", "Asia/Beirut",
  "Australia/Lord_Howe", "Australia/Adelaide", "Asia/Kathmandu", "Pacific/Chatham", "Pacific/Kiritimati", "Pacific/Pago_Pago",
  "America/St_Johns", "Africa/Casablanca", "America/Asuncion", "Asia/Gaza",
];

describe("QA: a whole year of 5-minute runs", () => {
  it.each(ZONES)("%s: each Sunday and month end exactly once, at local 20:00, over midnight-to-midnight periods", (tz) => {
    const seen = new Map<string, number>();
    // Only the hours around any zone's local 20:00 matter, but every 5-minute tick of the year is cheap enough to skip nothing.
    for (let ms = Date.parse("2025-12-31T00:00:00Z"); ms < Date.parse("2027-01-02T00:00:00Z"); ms += 5 * MIN) {
      const local = localParts(new Date(ms), tz);
      const due = summariesDue(new Date(ms), tz);
      if (!due.length) continue;
      expect(local.minutes, `${tz} ${new Date(ms).toISOString()}`).toBeGreaterThanOrEqual(1200);
      expect(local.minutes).toBeLessThan(1260);
      for (const d of due) {
        const key = `${d.kind} ${d.claimAt}`;
        if (seen.has(key)) {
          seen.set(key, seen.get(key)! + 1);
          continue;
        }
        seen.set(key, 1);
        const first = d.kind === "week" ? shiftDate(local.date, -6) : `${local.date.slice(0, 7)}-01`;
        // from is the first instant of its local date, to the first instant of the day after today.
        expect(localParts(d.from, tz).date, `${tz} from ${key}`).toBe(first);
        expect(localParts(new Date(d.from.getTime() - MIN), tz).date).toBe(shiftDate(first, -1));
        expect(localParts(d.to, tz).date, `${tz} to ${key}`).toBe(shiftDate(local.date, 1));
        expect(localParts(new Date(d.to.getTime() - MIN), tz).date).toBe(local.date);
      }
    }
    const dates = (kind: string) => [...seen.keys()].filter((k) => k.startsWith(kind) && k.split(" ")[1].startsWith("2026")).map((k) => k.split(" ")[1].slice(0, 10));
    const sundays: string[] = [];
    const monthEnds: string[] = [];
    for (let d = "2026-01-01"; d < "2027-01-01"; d = shiftDate(d, 1)) {
      if (new Date(`${d}T12:00:00Z`).getUTCDay() === 0) sundays.push(d);
      if (shiftDate(d, 1).endsWith("-01")) monthEnds.push(d);
    }
    expect(dates("week")).toEqual(sundays);
    expect(dates("month")).toEqual(monthEnds);
    // 12 ticks of 5 minutes in the 60-minute window.
    expect([...new Set(seen.values())]).toEqual([12]);
  }, 120_000);
});

describe("QA: send once", () => {
  it("jittery, duplicated and out-of-order runs around the window send once", async () => {
    const h = harness([target({ subscriptions: [sub(1), sub(2)] })]);
    const times = [-1, 59 * MIN, 0, 0, 5 * MIN + 17, 4 * MIN, 59 * MIN + 59_999, 60 * MIN, 3 * 3600_000].map((d) => SUN + d);
    await Promise.all(times.map((t) => h.run(t)));
    for (const t of times) await h.run(t);
    expect(h.sent).toHaveLength(2);
  });

  it("flipping between the far ends of the date line never sends a second summary for one Sunday", async () => {
    const t = target();
    const h = harness([t]);
    const zones = ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC", "Pacific/Kiritimati"];
    for (let ms = Date.parse("2026-12-19T00:00:00Z"), i = 0; ms < Date.parse("2026-12-22T12:00:00Z"); ms += 5 * MIN, i++) {
      t.timezone = zones[Math.floor(i / 7) % zones.length];
      await h.run(ms);
    }
    expect(h.sent.map((s) => s.tag)).toEqual(["lift-summary-week-2026-12-19"]);
  });

  it("a later run that sees the workout deleted or added sends nothing more", async () => {
    let has = true;
    const h = harness([target()], { has: async () => has });
    await h.run(SUN);
    has = false;
    await h.run(SUN + 5 * MIN);
    has = true;
    await h.run(SUN + 10 * MIN);
    expect(h.sent).toHaveLength(1);
  });

  it("push service down all window: nothing is sent late after it", async () => {
    let up = false;
    const h = harness([target()], { send: async () => (up ? { ok: true } : { ok: false, gone: false }) });
    for (let m = 0; m < 60; m += 5) await h.run(SUN + m * MIN);
    up = true;
    await h.run(SUN + 60 * MIN);
    expect(h.sent).toEqual([]);
    expect(h.claims.size).toBe(0);
  });

  it("two users on the same Sunday do not share a claim, and only the one with a workout is told", async () => {
    const h = harness([target(), target({ userId: "u2", subscriptions: [sub(2)] }), target({ userId: "u3", subscriptions: [sub(3)] })], {
      has: async (u) => u !== "u2",
    });
    await h.run(SUN);
    await h.run(SUN + 5 * MIN);
    expect(h.sent.map((s) => s.user)).toEqual([sub(1).endpoint, sub(3).endpoint]);
  });
});

describe("QA: gym reminders behave as before", () => {
  const reminders = { days: [0, 1, 3], time: "19:30", skipDate: "2026-12-28", snoozedUntil: "2026-12-20T20:30:00.000Z" };
  const gym = (h: ReturnType<typeof harness>) => h.sent.filter((s) => !s.tag.startsWith("lift-summary")).map(({ payload, at }) => ({ payload, at }));

  it.each(["UTC", "Europe/Berlin", "America/New_York", "Asia/Kathmandu"])("%s: two weeks of runs give the same reminders with summaries on, off or failing", async (tz) => {
    const results = [];
    for (const has of [async () => true, async () => false, async () => Promise.reject(new Error("down"))]) {
      const h = harness([target({ timezone: tz, reminders, gymDates: ["2026-12-31"], dateTimes: { "2026-12-31": "20:00" } })], { has });
      for (let ms = Date.parse("2026-12-20T00:00:00Z"); ms < Date.parse("2027-01-04T00:00:00Z"); ms += 5 * MIN) await h.run(ms);
      results.push(gym(h));
    }
    expect(results[0].length).toBeGreaterThan(4);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  }, 60_000);

  it("a failing summary push is retried without repeating the reminder sent in the same run", async () => {
    let up = false;
    const h = harness([target({ reminders: { days: [0], time: "20:00" } })], {
      send: async (_s, p) => (!up && JSON.parse(p).kind === "summary" ? { ok: false, gone: false } : { ok: true }),
    });
    await h.run(SUN);
    up = true;
    await h.run(SUN + 5 * MIN);
    await h.run(SUN + 10 * MIN);
    expect(h.sent.map((s) => s.tag)).toEqual(["lift-reminder-2026-12-20", "lift-summary-week-2026-12-19"]);
  });
});

describe("QA: the notification opens the period it was sent for", () => {
  // The device saves its week start setting in profiles.reminders (lib/push/client.ts).
  const NOW = SUN + 5 * MIN;

  async function weekly(weekStart: WeekStart, workout: Date) {
    const h = harness([target({ reminders: { weekStart } })], { has: async (_u, from, to) => workout >= from && workout < to });
    await h.run(NOW);
    const push = h.sent.find((s) => s.tag.startsWith("lift-summary-week"));
    if (!push) return { notified: false, shownHasWorkout: null };
    const date = new URL(JSON.parse(push.payload).url, "https://x").searchParams.get("date");
    const start = parsePeriod("week", date, weekStart, new Date(NOW))!;
    return { notified: true, shownHasWorkout: inPeriod({ started_at: workout.toISOString() }, start, shiftPeriod("week", start, 1)) };
  }

  it.each([0, 1] as const)("week start %i: a midweek workout is notified and shown", async (ws) => {
    expect(await weekly(ws, new Date("2026-12-16T12:00:00Z"))).toEqual({ notified: true, shownHasWorkout: true });
  });

  it("Monday start: a Sunday workout is shown", async () => {
    expect(await weekly(1, new Date("2026-12-20T12:00:00Z"))).toEqual({ notified: true, shownHasWorkout: true });
  });

  it("Sunday start: never notified about a week that shows no workout (only trained this Sunday)", async () => {
    expect(await weekly(0, new Date("2026-12-20T12:00:00Z"))).not.toEqual({ notified: true, shownHasWorkout: false });
  });

  it("Sunday start: a week with a workout on its first day still notifies", async () => {
    expect((await weekly(0, new Date("2026-12-13T12:00:00Z"))).notified).toBe(true);
  });
});
