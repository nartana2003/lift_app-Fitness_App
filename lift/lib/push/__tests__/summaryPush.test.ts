import { describe, expect, it } from "vitest";
import { dayKey } from "../../progress";
import { parsePeriod } from "../../summary";
import type { PushSub } from "../endpoint";
import { runReminderJob, type Claim, type ReminderStore, type ReminderTarget } from "../reminderJob";
import type { PushSender } from "../send";
import { summariesDue, summaryPayload, SUMMARY_TTL_SEC } from "../summaryPush";

const at = (iso: string) => new Date(iso);
const kinds = (iso: string, tz = "UTC") => summariesDue(at(iso), tz).map((s) => s.kind);
const SUNDAY = "2026-12-20";

describe("summariesDue", () => {
  it("weekly: Sunday from 20:00, for three hours, on no other day", () => {
    expect(kinds(`${SUNDAY}T19:59:59Z`)).toEqual([]);
    expect(kinds(`${SUNDAY}T20:00:00Z`)).toEqual(["week"]);
    expect(kinds(`${SUNDAY}T22:59:59Z`)).toEqual(["week"]);
    expect(kinds(`${SUNDAY}T23:00:00Z`)).toEqual([]);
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
      { kind: "week", date: "2026-12-19", from: at("2026-12-14T05:00:00Z"), to: at("2026-12-21T05:00:00Z") },
    ]);
    // 30 April ends earlier in Auckland than in UTC.
    expect(summariesDue(at("2026-04-30T08:01:00Z"), "Pacific/Auckland")).toEqual([
      { kind: "month", date: "2026-04-30", from: at("2026-03-31T11:00:00Z"), to: at("2026-04-30T12:00:00Z") },
    ]);
  });

  it("a week with a clock change still runs midnight to midnight", () => {
    // Berlin leaves summer time on Sunday 25 Oct 2026: 20:00 is 19:00 UTC.
    expect(kinds("2026-10-25T18:30:00Z", "Europe/Berlin")).toEqual([]);
    expect(summariesDue(at("2026-10-25T19:01:00Z"), "Europe/Berlin")[0]).toMatchObject({ from: at("2026-10-18T22:00:00Z"), to: at("2026-10-25T23:00:00Z") });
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

describe("runReminderJob: summaries and one send only", () => {
  const sub = (n: number): PushSub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } });
  const NOW = at(`${SUNDAY}T20:01:00Z`);

  /** A store that remembers sends like push_sends does; `workouts` are start times. */
  function setup(o: { target?: Partial<ReminderTarget>; workouts?: string[]; claim?: () => Promise<Claim>; send?: PushSender } = {}) {
    const claimed = new Set<string>();
    const sent: { tag: string; ttl?: number; to: string }[] = [];
    const store: ReminderStore = {
      loadTargets: async () => [{ userId: "u1", timezone: "UTC", reminders: null, gymDates: [], subscriptions: [sub(1)], ...o.target }],
      removeSubscription: async () => {},
      claimSend: async (u, k) => {
        if (o.claim) return o.claim();
        const id = `${u} ${k}`;
        if (claimed.has(id)) return "taken";
        claimed.add(id);
        return "new";
      },
      releaseSend: async (u, k) => void claimed.delete(`${u} ${k}`),
      hasWorkout: async (_u, from, to) => (o.workouts ?? [`${SUNDAY}T09:00:00Z`]).some((w) => at(w) >= from && at(w) < to),
    };
    const send: PushSender = async (s, p, ttl) => {
      const res = o.send ? await o.send(s, p, ttl) : { ok: true as const };
      if (res.ok) sent.push({ tag: JSON.parse(p).tag, ttl, to: s.endpoint });
      return res;
    };
    return { sent, run: (now: Date = NOW) => runReminderJob(store, send, now) };
  }

  it("sends the weekly summary to every device, once, however often the job runs", async () => {
    const { sent, run } = setup({ target: { subscriptions: [sub(1), sub(2)] } });
    await Promise.all([run(), run()]);
    await run(at(`${SUNDAY}T21:01:00Z`));
    expect(sent).toEqual([1, 2].map((n) => ({ tag: "lift-summary-week-2026-12-19", ttl: SUMMARY_TTL_SEC, to: sub(n).endpoint })));
  });

  it("nothing for a week or month without a workout", async () => {
    const { sent, run } = setup({ workouts: ["2026-12-13T09:00:00Z", "2026-12-21T09:00:00Z"] });
    expect(await run()).toMatchObject({ due: 0, sent: 0 });
    const month = setup({ workouts: ["2026-11-30T09:00:00Z"] });
    await month.run(at("2026-12-31T20:01:00Z"));
    expect([...sent, ...month.sent]).toEqual([]);
  });

  it("sends both when a month ends on a Sunday, and the gym reminder of that hour", async () => {
    const { sent, run } = setup({ workouts: ["2027-01-31T09:00:00Z"], target: { reminders: { days: [0], time: "20:00" } } });
    expect(await run(at("2027-01-31T20:01:00Z"))).toMatchObject({ due: 3, sent: 3 });
    expect(sent.map((s) => s.tag)).toEqual(["lift-reminder-2027-01-31", "lift-summary-week-2027-01-30", "lift-summary-month-2027-01-31"]);
  });

  it("nothing delivered: the next run tries again", async () => {
    let up = false;
    const { sent, run } = setup({ send: async () => (up ? { ok: true } : { ok: false, gone: false }) });
    expect(await run()).toMatchObject({ sent: 0, failed: 1 });
    up = true;
    await run(at(`${SUNDAY}T21:01:00Z`));
    await run(at(`${SUNDAY}T22:01:00Z`));
    expect(sent).toHaveLength(1);
  });

  it("without the push_sends table reminders still go out, summaries wait", async () => {
    for (const claim of [async (): Promise<Claim> => "unknown", async (): Promise<Claim> => Promise.reject(new Error("offline"))]) {
      const { sent, run } = setup({ claim, target: { reminders: { days: [0], time: "20:00" } } });
      expect(await run()).toMatchObject({ due: 1, sent: 1 });
      expect(sent.map((s) => s.tag)).toEqual(["lift-reminder-2026-12-20"]);
    }
  });

  it("two schedulers in the same hour send a gym reminder once; one moved to later still comes", async () => {
    const target = { reminders: { days: [0], time: "17:00" }, gymDates: [] as string[], dateTimes: {} as Record<string, string> };
    const { sent, run } = setup({ target, workouts: [] });
    await run(at(`${SUNDAY}T17:01:00Z`));
    await run(at(`${SUNDAY}T17:40:00Z`));
    expect(sent).toHaveLength(1);
    target.dateTimes[SUNDAY] = "19:00";
    await run(at(`${SUNDAY}T19:01:00Z`));
    expect(sent).toHaveLength(2);
  });

  it("a snooze is sent once, and a second snooze again", async () => {
    const target = { reminders: { days: [], snoozedUntil: `${SUNDAY}T17:30:00Z` } };
    const { sent, run } = setup({ target, workouts: [] });
    await run(at(`${SUNDAY}T17:40:00Z`));
    await run(at(`${SUNDAY}T18:01:00Z`));
    expect(sent).toHaveLength(1);
    target.reminders.snoozedUntil = `${SUNDAY}T18:30:00Z`;
    await run(at(`${SUNDAY}T19:01:00Z`));
    expect(sent).toHaveLength(2);
  });
});
