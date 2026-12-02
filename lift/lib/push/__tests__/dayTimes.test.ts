import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { reminderDue, timeForDate, normalizeServerReminder } from "../schedule";
import { behindDue, notYetDue } from "../nudges";
import { runReminderJob, supabaseReminderStore, type ReminderStore, type ReminderTarget } from "../reminderJob";
import type { PushSender } from "../send";
import type { PushSub } from "../endpoint";

// Own reminder times: Wednesday 06:00, Thursday 17:00, everything else 18:00 (issue 37).
// 2026-10-14 is a Wednesday. All times are UTC and the user's zone is UTC.

const at = (iso: string) => new Date(iso);
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const weekday = { days: [3, 4], time: "18:00", dayTimes: { 3: "06:00", 4: "17:00" } };

describe("timeForDate", () => {
  const r = normalizeServerReminder(weekday);
  it("date time, then weekday time, then default", () => {
    expect(timeForDate(r, WED)).toBe("06:00");
    expect(timeForDate(r, THU)).toBe("17:00");
    expect(timeForDate(r, FRI)).toBe("18:00");
    expect(timeForDate(r, WED, { [WED]: "09:30" })).toBe("09:30");
  });
  it("ignores an invalid date time", () => {
    expect(timeForDate(r, WED, { [WED]: "9:30" })).toBe("06:00");
    expect(timeForDate(r, WED, { [WED]: "" })).toBe("06:00");
  });
});

describe("reminderDue with weekday times", () => {
  it("Wednesday fires at 06:00, Thursday at 17:00, and neither at the default time", () => {
    expect(reminderDue(weekday, [], at("2026-10-14T06:10:00Z"), "UTC")).toEqual({ kind: "gym", date: WED });
    expect(reminderDue(weekday, [], at("2026-10-15T17:10:00Z"), "UTC")).toEqual({ kind: "gym", date: THU });
    expect(reminderDue(weekday, [], at("2026-10-14T18:10:00Z"), "UTC")).toBeNull();
    expect(reminderDue(weekday, [], at("2026-10-15T18:10:00Z"), "UTC")).toBeNull();
  });
  it("never early, and not on the other day's time", () => {
    expect(reminderDue(weekday, [], at("2026-10-14T05:59:00Z"), "UTC")).toBeNull();
    expect(reminderDue(weekday, [], at("2026-10-14T17:10:00Z"), "UTC")).toBeNull();
    expect(reminderDue(weekday, [], at("2026-10-15T06:10:00Z"), "UTC")).toBeNull();
  });
  it("fires exactly once across an hourly run", () => {
    let hits = 0;
    for (let m = 0; m < 2 * 1440; m += 60) {
      if (reminderDue(weekday, [], new Date(at("2026-10-14T00:00:00Z").getTime() + m * 60_000 + 10 * 60_000), "UTC")) hits++;
    }
    expect(hits).toBe(2);
  });
  it("a weekday time is honoured in another zone", () => {
    // 06:00 in Sydney (UTC+11 in October) is 19:00 UTC the day before.
    expect(reminderDue(weekday, [], at("2026-10-13T19:10:00Z"), "Australia/Sydney")).toEqual({ kind: "gym", date: WED });
    expect(reminderDue(weekday, [], at("2026-10-14T06:10:00Z"), "Australia/Sydney")).toBeNull();
  });
  it("without dayTimes everything is as before", () => {
    const old = { days: [3], time: "18:00" };
    expect(reminderDue(old, [], at("2026-10-14T18:10:00Z"), "UTC")).toEqual({ kind: "gym", date: WED });
    expect(reminderDue(old, [], at("2026-10-14T06:10:00Z"), "UTC")).toBeNull();
  });
});

describe("reminderDue with a time for one date", () => {
  it("a planned date's own time beats the weekday time", () => {
    const dt = { [WED]: "09:00" };
    expect(reminderDue(weekday, [WED], at("2026-10-14T06:10:00Z"), "UTC", 60, dt)).toBeNull();
    expect(reminderDue(weekday, [WED], at("2026-10-14T09:10:00Z"), "UTC", 60, dt)).toEqual({ kind: "gym", date: WED });
  });
  it("only that date changes: the next Wednesday keeps its weekday time", () => {
    const dt = { [WED]: "09:00" };
    expect(reminderDue(weekday, [WED], at("2026-10-21T06:10:00Z"), "UTC", 60, dt)).toEqual({ kind: "gym", date: "2026-10-21" });
  });
  it("a marked date that is not a usual day uses the default, or its own time", () => {
    const only = { days: [] as number[], time: "18:00" };
    expect(reminderDue(only, [FRI], at("2026-10-16T18:10:00Z"), "UTC")).toEqual({ kind: "gym", date: FRI });
    expect(reminderDue(only, [FRI], at("2026-10-16T07:10:00Z"), "UTC", 60, { [FRI]: "07:00" })).toEqual({ kind: "gym", date: FRI });
    expect(reminderDue(only, [FRI], at("2026-10-16T18:10:00Z"), "UTC", 60, { [FRI]: "07:00" })).toBeNull();
  });
  it("a skipped date stays skipped even with its own time", () => {
    expect(reminderDue({ ...weekday, skipDate: WED }, [WED], at("2026-10-14T09:10:00Z"), "UTC", 60, { [WED]: "09:00" })).toBeNull();
  });
});

describe("nudges follow the day's time", () => {
  const data = { workoutStarts: [] as string[] };
  it("'haven't gone yet' is an hour after that day's own time, not the default", () => {
    const smart = { ...weekday, smart: true };
    const due = notYetDue(smart, [], data, at("2026-10-14T07:10:00Z"), "UTC");
    expect(due).toMatchObject({ kind: "not-yet", date: WED, time: "06:00", learned: false });
    expect(notYetDue(smart, [], data, at("2026-10-14T19:10:00Z"), "UTC")).toBeNull();
  });
  it("a date time moves it too", () => {
    const smart = { ...weekday, smart: true };
    expect(notYetDue(smart, [WED], data, at("2026-10-14T10:10:00Z"), "UTC", 60, { [WED]: "09:00" })).toMatchObject({ date: WED, time: "09:00" });
    expect(notYetDue(smart, [WED], data, at("2026-10-14T07:10:00Z"), "UTC", 60, { [WED]: "09:00" })).toBeNull();
  });
  it("'behind' on Thursday goes out at Thursday's own time", () => {
    const behind = { ...weekday, behindNudge: true };
    const d = { weekSets: [], targets: { Biceps: 5 } };
    const muscleOf = (id: string) => (id === "curl" ? ["Biceps"] : []);
    expect(behindDue(behind, d, muscleOf, at("2026-10-15T17:05:00Z"), "UTC")).toMatchObject({ kind: "behind", date: THU });
    expect(behindDue(behind, d, muscleOf, at("2026-10-15T18:05:00Z"), "UTC")).toBeNull();
  });
});

describe("runReminderJob with their own times", () => {
  const SUB: PushSub = { endpoint: "https://fcm.googleapis.com/fcm/send/1", keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } };
  const store = (target: Partial<ReminderTarget>): ReminderStore => ({
    loadTargets: async () => [{ userId: "u1", timezone: "UTC", reminders: weekday, gymDates: [], subscriptions: [SUB], ...target }],
    removeSubscription: async () => {},
  });
  const sender = (sent: string[]): PushSender => async (_s, payload) => {
    sent.push(payload);
    return { ok: true };
  };

  it("sends the Wednesday reminder at 06:10 and nothing at 18:10", async () => {
    const sent: string[] = [];
    const early = await runReminderJob(store({}), sender(sent), at("2026-10-14T06:10:00Z"));
    expect(early).toMatchObject({ due: 1, sent: 1 });
    expect(JSON.parse(sent[0])).toMatchObject({ kind: "reminder", tag: "lift-reminder-2026-10-14" });
    const late = await runReminderJob(store({}), sender([]), at("2026-10-14T18:10:00Z"));
    expect(late).toMatchObject({ due: 0, sent: 0 });
  });

  it("uses the target's dateTimes", async () => {
    const sent: string[] = [];
    const t = { gymDates: [WED], dateTimes: { [WED]: "09:00" } };
    expect((await runReminderJob(store(t), sender(sent), at("2026-10-14T06:10:00Z"))).due).toBe(0);
    expect((await runReminderJob(store(t), sender(sent), at("2026-10-14T09:10:00Z"))).sent).toBe(1);
  });

  it("a target without dateTimes still works", async () => {
    expect((await runReminderJob(store({ dateTimes: undefined }), sender([]), at("2026-10-15T17:10:00Z"))).sent).toBe(1);
  });
});

describe("supabaseReminderStore reads reminder_time", () => {
  const P256 = "B" + "A".repeat(86);
  function fakeAdmin(data: Record<string, unknown[]>) {
    const selects: string[] = [];
    const from = (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "in", "eq", "gte", "lte", "limit"]) {
        chain[m] = (...args: unknown[]) => {
          if (table === "planned_days" && m === "select") selects.push(String(args[0]));
          return chain;
        };
      }
      chain.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: data[table] ?? [], error: null }).then(ok);
      return chain;
    };
    return { client: { from } as unknown as SupabaseClient, selects };
  }

  it("a database without the column falls back to the old select, so gym days still get reminders", async () => {
    const selects: string[] = [];
    const from = (table: string) => {
      const chain: Record<string, unknown> = {};
      let cols = "";
      for (const m of ["select", "in", "eq", "gte", "lte", "limit"]) {
        chain[m] = (...args: unknown[]) => {
          if (m === "select") cols = String(args[0]);
          if (table === "planned_days" && m === "select") selects.push(cols);
          return chain;
        };
      }
      chain.then = (ok: (v: unknown) => unknown) => {
        if (table === "planned_days" && cols.includes("reminder_time")) return Promise.resolve({ data: null, error: { message: "column does not exist" } }).then(ok);
        const rows: Record<string, unknown[]> = {
          push_subscriptions: [{ user_id: "u1", endpoint: SUBS.endpoint, keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) } }],
          profiles: [{ id: "u1", timezone: "UTC", reminders: weekday }],
          planned_days: [{ user_id: "u1", date: "2026-10-16" }],
        };
        return Promise.resolve({ data: rows[table] ?? [], error: null }).then(ok);
      };
      return chain;
    };
    const [t] = await supabaseReminderStore({ from } as unknown as SupabaseClient).loadTargets(new Date("2026-10-14T12:00:00Z"));
    expect(selects).toEqual(["user_id, date, reminder_time", "user_id, date"]);
    expect(t.gymDates).toEqual(["2026-10-16"]);
    expect(t.dateTimes).toEqual({});
  });

  it("selects the column and maps time values to HH:MM per user and date", async () => {
    const { client, selects } = fakeAdmin({
      push_subscriptions: [{ user_id: "u1", endpoint: SUBS.endpoint, keys: { p256dh: P256, auth: "a".repeat(22) } }],
      profiles: [{ id: "u1", timezone: "UTC", reminders: weekday }],
      planned_days: [
        { user_id: "u1", date: "2026-10-14", reminder_time: "06:00:00" },
        { user_id: "u1", date: "2026-10-15", reminder_time: "17:30" },
        { user_id: "u1", date: "2026-10-16", reminder_time: null },
        { user_id: "u1", date: "2026-10-17", reminder_time: "99:99:00" },
        { user_id: "u1", date: "2026-10-18" },
      ],
    });
    const [t] = await supabaseReminderStore(client).loadTargets(new Date("2026-10-14T12:00:00Z"));
    expect(selects[0]).toContain("reminder_time");
    expect(t.dateTimes).toEqual({ "2026-10-14": "06:00", "2026-10-15": "17:30" });
    expect(t.gymDates).toEqual(["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"]);
  });
});

const SUBS = { endpoint: "https://fcm.googleapis.com/fcm/send/9" };
