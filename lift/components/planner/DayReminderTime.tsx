"use client";

import { useEffect, useState } from "react";
import { formatClock, isValidTime, reminderTimeFor, useReminders } from "@/lib/reminders";
import { currentPushState, pushAvailable } from "@/lib/push/client";
import { setReminderTime } from "@/lib/planner";
import type { PlannedDayRow } from "@/lib/offline/db";

/**
 * Weekly Plan day panel: the reminder time for one planned day, with a way to
 * change it for that day only. Shown only while notifications are on for this
 * phone. A day without its own time uses its weekday's time or the default.
 */
export function DayReminderTime({ date, row }: { date: string; row: PlannedDayRow }) {
  const r = useReminders();
  const [pushOn, setPushOn] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!pushAvailable()) return;
    let live = true;
    void currentPushState().then((s) => live && setPushOn(s === "on"));
    return () => {
      live = false;
    };
  }, []);

  if (!pushOn || row.status !== "planned") return null;
  const own = isValidTime(row.reminder_time) ? row.reminder_time : null;
  const time = reminderTimeFor(r, date, own ? { [date]: own } : undefined);

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-border px-3 py-2 mb-3">
      <span className="text-sm">
        Reminder <span className="font-semibold">{formatClock(time)}</span>
        {own && <span className="text-muted"> (this day only)</span>}
      </span>
      {editing ? (
        <span className="flex flex-wrap items-center gap-2">
          <input
            className="field w-auto py-1"
            type="time"
            aria-label="Reminder time for this day"
            value={time}
            onChange={(e) => {
              if (isValidTime(e.target.value)) void setReminderTime(date, e.target.value);
            }}
          />
          {own && (
            <button type="button" className="chip shrink-0 py-1.5" onClick={() => void setReminderTime(date, null)}>
              Use default
            </button>
          )}
          <button type="button" className="chip shrink-0 py-1.5" onClick={() => setEditing(false)}>
            Done
          </button>
        </span>
      ) : (
        <button type="button" className="chip shrink-0 py-1.5" onClick={() => setEditing(true)}>
          Change
        </button>
      )}
    </div>
  );
}
