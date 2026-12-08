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
    <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-surface-2 py-1 pl-3 pr-1">
      <span className="flex items-center gap-2 text-sm">
        <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        <span>
          Reminder <span className="font-semibold">{formatClock(time)}</span>
          {own && <span className="text-muted"> (this day only)</span>}
        </span>
      </span>
      {editing ? (
        <span className="flex flex-wrap items-center gap-2 py-1 pr-2">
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
        <button type="button" className="min-h-11 shrink-0 rounded-xl px-3 text-sm font-semibold" onClick={() => setEditing(true)}>
          Edit time
        </button>
      )}
    </div>
  );
}
