import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { NUDGE_SNOOZE_OPTIONS, normalizeNudgeReminder, reminderActions } from "../nudges";
import { SNOOZE_OPTIONS, normalizeReminders } from "../../reminders";

describe("copies of lib/reminders.ts values", () => {
  it("agree", () => {
    expect([...NUDGE_SNOOZE_OPTIONS]).toEqual([...SNOOZE_OPTIONS]);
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
        snoozeMin: a.snoozeMin,
      });
    }
  });

  it("drops stored smart and behindNudge keys (removed switches)", () => {
    const n = normalizeNudgeReminder({ smart: true, behindNudge: false, snoozeMin: 30, days: [1], time: "07:00" });
    expect(n).not.toHaveProperty("smart");
    expect(n).not.toHaveProperty("behindNudge");
    expect(n).toMatchObject({ snoozeMin: 30, days: [1], time: "07:00" });
  });
});

describe("actions", () => {
  it("Skip today and Snooze buttons follow the snooze length", () => {
    expect(reminderActions(60)).toEqual([
      { action: "skip", title: "Skip today" },
      { action: "snooze", title: "Snooze 1 h" },
    ]);
    expect(reminderActions(15)[1].title).toBe("Snooze 15 min");
  });
});
