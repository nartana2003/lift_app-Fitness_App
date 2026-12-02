import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  BEHIND_WEEKDAY,
  NUDGE_SNOOZE_OPTIONS,
  behindDue,
  normalizeNudgeReminder,
  nudgePayload,
  reminderActions,
  type NudgeSet,
} from "../nudges";
import { SNOOZE_OPTIONS, normalizeReminders } from "../../reminders";

// Monday 2026-10-26 .. Sunday 2026-11-01. Thursday is 2026-10-29.
const at = (iso: string) => new Date(iso);
const BICEPS = "biceps-curl";
const muscleOf = (id: string) => (id === BICEPS ? ["Biceps"] : id === "squat" ? ["Quads", "Glutes"] : []);
const set = (started_at: string, exercise_id = BICEPS, is_warmup = false): NudgeSet => ({ started_at, exercise_id, is_warmup });

describe("copies of lib/reminders.ts values", () => {
  it("agree", () => {
    expect([...NUDGE_SNOOZE_OPTIONS]).toEqual([...SNOOZE_OPTIONS]);
    expect(BEHIND_WEEKDAY).toBe(4);
  });

  it("normalizeNudgeReminder matches normalizeReminders on the shared fields", () => {
    const inputs: unknown[] = [
      null,
      [],
      { behindNudge: false, snoozeMin: 30, days: [1], time: "07:00" },
      { behindNudge: 1, snoozeMin: 45 },
      { days: [3, 4], dayTimes: { "3": "06:00", "4": "17:00", "8": "09:00" } },
    ];
    for (const raw of inputs) {
      const a = normalizeReminders(raw);
      expect(normalizeNudgeReminder(raw)).toEqual({
        days: a.days,
        time: a.time,
        dayTimes: a.dayTimes,
        skipDate: a.skipDate,
        snoozedUntil: a.snoozedUntil,
        behindNudge: a.behindNudge,
        snoozeMin: a.snoozeMin,
      });
    }
  });

  it("drops a stored smart key (the removed Smart reminders switch)", () => {
    const n = normalizeNudgeReminder({ smart: true, behindNudge: false, snoozeMin: 30, days: [1], time: "07:00" });
    expect(n).not.toHaveProperty("smart");
    expect(n).toMatchObject({ behindNudge: false, snoozeMin: 30, days: [1], time: "07:00" });
  });
});

describe("behindDue (behind on weekly goal)", () => {
  const r = { time: "18:00" };
  const THU = at("2026-10-29T18:10:00Z");
  const targets = { Biceps: 4, Quads: 2 };
  const weekSets = [set("2026-10-26T17:00:00Z"), set("2026-10-27T17:00:00Z"), set("2026-10-27T17:00:00Z", "squat")];

  it("fires on Thursday at the reminder time when sets are short", () => {
    // Biceps 2/4, Quads 1/2: 3 sets left across 2 muscles. Glutes has no target.
    expect(behindDue(r, { weekSets, targets }, muscleOf, THU, "UTC")).toEqual({ kind: "behind", date: "2026-10-29", setsLeft: 3, muscles: 2 });
  });

  it("only on Thursday and only in the window", () => {
    expect(behindDue(r, { weekSets, targets }, muscleOf, at("2026-10-28T18:10:00Z"), "UTC")).toBeNull();
    expect(behindDue(r, { weekSets, targets }, muscleOf, at("2026-10-29T17:59:00Z"), "UTC")).toBeNull();
    expect(behindDue(r, { weekSets, targets }, muscleOf, at("2026-10-29T19:00:00Z"), "UTC")).toBeNull();
  });

  it("nothing when every target is met or there are no targets", () => {
    const enough = [...weekSets, set("2026-10-28T17:00:00Z"), set("2026-10-28T17:00:00Z"), set("2026-10-28T17:00:00Z", "squat")];
    expect(behindDue(r, { weekSets: enough, targets }, muscleOf, THU, "UTC")).toBeNull();
    expect(behindDue(r, { weekSets: [], targets: {} }, muscleOf, THU, "UTC")).toBeNull();
    expect(behindDue(r, { weekSets: [], targets: { Biceps: 0, Chest: -3, Back: 2.5 } }, muscleOf, THU, "UTC")).toBeNull();
  });

  it("counts Monday to now only and skips warm-ups", () => {
    const old = [set("2026-10-25T17:00:00Z"), set("2026-10-25T17:00:00Z"), set("2026-10-29T17:00:00Z", BICEPS, true)];
    expect(behindDue(r, { weekSets: old, targets: { Biceps: 1 } }, muscleOf, THU, "UTC")).toMatchObject({ kind: "behind", setsLeft: 1 });
    const later = [set("2026-10-29T19:00:00Z")];
    expect(behindDue(r, { weekSets: later, targets: { Biceps: 1 } }, muscleOf, THU, "UTC")).toMatchObject({ kind: "behind", setsLeft: 1 });
  });

  it("respects the switch, skip and snooze", () => {
    expect(behindDue({ ...r, behindNudge: false }, { weekSets, targets }, muscleOf, THU, "UTC")).toBeNull();
    expect(behindDue({ ...r, skipDate: "2026-10-29" }, { weekSets, targets }, muscleOf, THU, "UTC")).toBeNull();
    expect(behindDue({ ...r, snoozedUntil: "2026-10-29T19:00:00Z" }, { weekSets, targets }, muscleOf, THU, "UTC")).toBeNull();
  });

  it("uses the user's Thursday", () => {
    // 2026-10-29T23:10Z is Friday 08:10 in Tokyo: not Thursday there.
    expect(behindDue({ time: "23:00" }, { weekSets, targets }, muscleOf, at("2026-10-29T23:10:00Z"), "UTC")).not.toBeNull();
    expect(behindDue({ time: "08:00" }, { weekSets, targets }, muscleOf, at("2026-10-29T23:10:00Z"), "Asia/Tokyo")).toBeNull();
  });
});

describe("payloads and actions", () => {
  const noEmoji = (s: string) => !/\p{Extended_Pictographic}/u.test(s);

  it("plain text with a per-day tag", () => {
    const b = nudgePayload({ kind: "behind", date: "2026-10-29", setsLeft: 3, muscles: 2 });
    expect(b).toEqual({ title: "Lift", body: "You're behind on your weekly goal: 3 sets left across 2 muscles.", url: "/", tag: "lift-behind-2026-10-29", kind: "reminder" });
    expect(nudgePayload({ kind: "behind", date: "2026-10-29", setsLeft: 1, muscles: 1 }).body).toBe(
      "You're behind on your weekly goal: 1 set left across 1 muscle.",
    );
    expect(noEmoji(b.body)).toBe(true);
    expect(JSON.stringify(b)).not.toMatch(/[<>]/);
  });

  it("Skip today and Snooze buttons follow the snooze length", () => {
    expect(reminderActions(60)).toEqual([
      { action: "skip", title: "Skip today" },
      { action: "snooze", title: "Snooze 1 h" },
    ]);
    expect(reminderActions(15)[1].title).toBe("Snooze 15 min");
  });
});
