"use client";

import { useEffect, useState } from "react";
import { formatClock, isValidTime, reminderTimeFor, useReminders } from "@/lib/reminders";
import { currentPushState, pushAvailable } from "@/lib/push/client";
import { setReminderTime } from "@/lib/planner";
import type { PlannedDayRow } from "@/lib/offline/db";

/** One divided row of the day panel (52px tall, 44px+ tap target). */
export const PANEL_ROW = "flex min-h-[52px] w-full items-center gap-2.5 border-t border-border px-4 text-left text-[15px]";

/** The 36px icon tile that starts a day panel row (same pattern as Collapsible). */
export function RowTile({ path }: { path: string }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-muted">
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={path} />
      </svg>
    </span>
  );
}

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

  const bell = <RowTile path="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />;

  if (!editing) {
    return (
      <button type="button" className={PANEL_ROW} onClick={() => setEditing(true)}>
        {bell}
        <span className="font-semibold">Reminder</span>
        <span className="ml-auto flex items-center gap-1.5 text-sm text-muted">
          {own && <span className="text-xs">(this day only)</span>}
          <span className="font-semibold text-text">{formatClock(time)}</span>
          <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        </span>
      </button>
    );
  }
  return (
    <div className="flex min-h-[52px] flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border px-4 py-2 text-[15px]">
      {bell}
      <span className="font-semibold">
        Reminder
        {own && <span className="text-xs font-normal text-muted"> (this day only)</span>}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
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
    </div>
  );
}
