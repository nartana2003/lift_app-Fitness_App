import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import {
  DEFAULT_REMINDERS,
  formatClock,
  getMarkedReminderTimes,
  nextReminder,
  normalizeDayTimes,
  normalizeReminders,
  reminderSummary,
  reminderTimeFor,
  saveReminders,
  getReminders,
  type ReminderSettings,
} from "../reminders";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const settings = (o: Partial<ReminderSettings> = {}): ReminderSettings => ({ ...DEFAULT_REMINDERS, ...o });

// 2026-10-14 is a Wednesday, 2026-10-15 a Thursday (local dates, so the tests do not depend on the machine's zone).
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const local = (y: number, m: number, d: number, hh = 0, mm = 0) => new Date(y, m - 1, d, hh, mm);

describe("normalizeDayTimes", () => {
  it("keeps weekdays 0 to 6 with a valid HH:MM, drops the rest", () => {
    expect(normalizeDayTimes({ "3": "06:00", "4": "17:00", "7": "09:00", "-1": "09:00", x: "09:00", "1": "25:00", "2": "9:00", "5": 600 })).toEqual({ 3: "06:00", 4: "17:00" });
  });
  it("accepts nothing else", () => {
    for (const bad of [null, undefined, "x", 5, [], ["06:00"]]) expect(normalizeDayTimes(bad)).toEqual({});
  });
});

describe("normalizeReminders dayTimes", () => {
  it("defaults to none and survives a save and load", async () => {
    expect(normalizeReminders(null).dayTimes).toEqual({});
    await saveReminders(settings({ days: [3, 4], dayTimes: { 3: "06:00", 4: "17:00" } }));
    expect((await getReminders()).dayTimes).toEqual({ 3: "06:00", 4: "17:00" });
  });
  it("old stored settings without dayTimes still load", () => {
    expect(normalizeReminders({ days: [1], time: "07:00" })).toMatchObject({ days: [1], time: "07:00", dayTimes: {} });
  });
});

describe("reminderTimeFor", () => {
  const r = settings({ days: [3, 4], time: "18:00", dayTimes: { 3: "06:00" } });
  it("uses the weekday time, else the default", () => {
    expect(reminderTimeFor(r, WED)).toBe("06:00");
    expect(reminderTimeFor(r, THU)).toBe("18:00");
  });
  it("a time for that exact date beats the weekday time", () => {
    expect(reminderTimeFor(r, WED, { [WED]: "05:30" })).toBe("05:30");
  });
  it("an invalid date time is ignored", () => {
    expect(reminderTimeFor(r, WED, { [WED]: "99:99" })).toBe("06:00");
  });
});

describe("nextReminder with their own times", () => {
  // Wednesday 06:00, Thursday 17:00, the example in issue 37.
  const r = settings({ days: [3, 4], time: "18:00", dayTimes: { 3: "06:00", 4: "17:00" } });

  it("Tuesday evening: next is Wednesday 06:00", () => {
    expect(nextReminder(r, local(2026, 10, 13, 20, 0))).toEqual(local(2026, 10, 14, 6, 0));
  });
  it("Wednesday after 06:00: next is Thursday 17:00", () => {
    expect(nextReminder(r, local(2026, 10, 14, 6, 1))).toEqual(local(2026, 10, 15, 17, 0));
  });
  it("Thursday morning: still Thursday 17:00", () => {
    expect(nextReminder(r, local(2026, 10, 15, 8, 0))).toEqual(local(2026, 10, 15, 17, 0));
  });
  it("a marked date's own time wins over its weekday time", () => {
    expect(nextReminder(r, local(2026, 10, 13, 20, 0), [WED], { [WED]: "05:00" })).toEqual(local(2026, 10, 14, 5, 0));
  });
  it("a marked Friday with no weekday time uses the default", () => {
    const only = settings({ days: [], time: "18:00" });
    expect(nextReminder(only, local(2026, 10, 14, 0, 0), [FRI])).toEqual(local(2026, 10, 16, 18, 0));
    expect(nextReminder(only, local(2026, 10, 14, 0, 0), [FRI], { [FRI]: "07:15" })).toEqual(local(2026, 10, 16, 7, 15));
  });
  it("no times at all behaves exactly as before", () => {
    const plain = settings({ days: [3], time: "18:00" });
    expect(nextReminder(plain, local(2026, 10, 13, 20, 0))).toEqual(local(2026, 10, 14, 18, 0));
  });
  it("skip and snooze still apply to a day with its own time", () => {
    expect(nextReminder({ ...r, skipDate: WED }, local(2026, 10, 13, 20, 0))).toEqual(local(2026, 10, 15, 17, 0));
  });
});

describe("reminderSummary", () => {
  it("without own times is unchanged", () => {
    expect(reminderSummary(settings({ days: [1, 3, 5], time: "18:00" }))).toBe("Mon, Wed, Fri at 6:00 pm");
    expect(reminderSummary(settings({ days: [0, 1, 2, 3, 4, 5, 6] }))).toBe("Every day at 6:00 pm");
  });
  it("lists each day's time when some have their own", () => {
    expect(reminderSummary(settings({ days: [3, 4, 5], time: "18:00", dayTimes: { 3: "06:00", 4: "17:00" } }))).toBe("Wed 6:00 am, Thu 5:00 pm, Fri 6:00 pm");
  });
  it("adds planned days after the usual ones", () => {
    expect(reminderSummary(settings({ days: [3], dayTimes: { 3: "06:00" } }), 1, 2)).toBe("Wed 6:00 am + 2 planned");
  });
});

describe("formatClock", () => {
  it("formats a valid time and leaves junk alone", () => {
    expect(formatClock("06:00")).toBe("6:00 am");
    expect(formatClock("17:30")).toBe("5:30 pm");
    expect(formatClock("00:05")).toBe("12:05 am");
    expect(formatClock("12:00")).toBe("12:00 pm");
    expect(formatClock("nope")).toBe("nope");
  });
});

describe("getMarkedReminderTimes", () => {
  const row = (date: string, o: Record<string, unknown> = {}) => ({
    id: `d-${date}`,
    date,
    routine_id: null,
    status: "planned" as const,
    workout_id: null,
    skip_reason: null,
    skip_note: null,
    moved_to: null,
    moved_from: null,
    created_at: "2026-10-01T00:00:00.000Z",
    ...o,
  });
  it("returns the own times of planned days from today on, ignoring other statuses, old dates and bad times", async () => {
    await db.planned_days.bulkAdd([
      row("2026-10-14", { reminder_time: "06:00" }),
      row("2026-10-15", { reminder_time: "17:00", status: "skipped" }),
      row("2026-10-16"),
      row("2026-10-17", { reminder_time: "nope" }),
      row("2026-10-10", { reminder_time: "08:00" }),
    ]);
    expect(await getMarkedReminderTimes("2026-10-12")).toEqual({ "2026-10-14": "06:00" });
  });
});
