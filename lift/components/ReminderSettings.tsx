"use client";

import { useEffect, useState } from "react";
import { useSettings } from "@/lib/settings";
import {
  DAY_SHORT,
  formatClock,
  formatNext,
  isValidTime,
  localDateKey,
  nextReminder,
  orderedDays,
  suggestedReminderTime,
  usualStartTime,
  updateReminders,
  useMarkedGymDates,
  useMarkedReminderTimes,
  useRecentWorkoutStarts,
  useReminders,
} from "@/lib/reminders";
import { currentPushState, disablePush, enablePush, pushAvailable, syncReminderSettings, type EnableResult } from "@/lib/push/client";
import { setRestPushEnabled, useRestPushEnabled } from "@/lib/restTimerPushClient";
import { Collapsible } from "@/components/Collapsible";
import { PrefRow, Switch as PrefSwitch } from "@/components/PreferenceControls";

export const PUSH_UNAVAILABLE =
  "Push notifications are not set up yet. Your reminder schedule is saved on this device and will be used once they are.";

export const PUSH_MESSAGES: Record<Exclude<EnableResult, "unavailable">, string> = {
  on: "Notifications are on for this phone.",
  denied: "Notifications are blocked. Allow them for Lift in your phone's settings.",
  signin: "Sign in to get reminders on this phone.",
  error: "Could not turn on notifications. Try again later.",
};
export const PUSH_OFF = "Notifications are off for this phone.";

export const REST_PUSH_UNAVAILABLE =
  "Rest timer alerts need push notifications, which are not set up yet. The in-app timer still chimes while Lift is open.";
export const REST_PUSH_NEEDS_NOTIFICATIONS = "Rest timer alerts are on. Enable notifications below so they reach this phone.";

/** Profile → Reminders: time, alerts and nudges. Saves on change. */
export function ReminderSettings() {
  const r = useReminders();
  const { weekStart } = useSettings();
  const [notice, setNotice] = useState<string | null>(null);
  const now = new Date();
  const marked = useMarkedGymDates(localDateKey(now));
  const next = nextReminder(r, now, marked, useMarkedReminderTimes(localDateKey(now)));
  const starts = useRecentWorkoutStarts();
  const suggested = suggestedReminderTime(r, starts, now);
  const usual = usualStartTime(starts, { now });
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const restPushOn = useRestPushEnabled();

  // Is this phone already subscribed? (Only where push can work at all.)
  useEffect(() => {
    if (!pushAvailable()) return;
    let live = true;
    void currentPushState().then((s) => live && setPushOn(s === "on"));
    return () => {
      live = false;
    };
  }, []);

  // Keep the server copy of the schedule in step while push is on.
  const schedule = JSON.stringify(r);
  useEffect(() => {
    if (!pushOn) return;
    const t = setTimeout(() => void syncReminderSettings(JSON.parse(schedule)), 800);
    return () => clearTimeout(t);
  }, [pushOn, schedule]);

  async function togglePush() {
    if (!pushAvailable()) return setNotice(PUSH_UNAVAILABLE);
    setPushBusy(true);
    try {
      if (pushOn) {
        await disablePush();
        setPushOn(false);
        setNotice(PUSH_OFF);
      } else {
        const res = await enablePush(r);
        setPushOn(res === "on");
        setNotice(res === "unavailable" ? PUSH_UNAVAILABLE : PUSH_MESSAGES[res]);
      }
    } finally {
      setPushBusy(false);
    }
  }

  function toggleRestPush(on: boolean) {
    if (on && !pushAvailable()) return setNotice(REST_PUSH_UNAVAILABLE);
    setRestPushEnabled(on);
    if (on && !pushOn) setNotice(REST_PUSH_NEEDS_NOTIFICATIONS);
  }

  return (
    <div className="space-y-3.5">
      <p className="text-sm text-muted">Reminders follow the days you plan in Weekly Plan.</p>

      <div className="rounded-xl border border-border divide-y divide-border">
        <label className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2">
          <span className="text-sm font-semibold">Reminder time</span>
          <input
            className="field-compact w-24 px-2! py-1! text-center"
            type="time"
            value={r.time}
            onChange={(e) => {
              const t = e.target.value;
              if (isValidTime(t)) void updateReminders((cur) => ({ ...cur, time: t }));
            }}
          />
        </label>
        {suggested && usual && (
          <div className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-1.5">
            <span className="min-w-0 text-[11px] text-muted">
              You usually start around <span className="font-semibold">{formatClock(usual)}</span>
            </span>
            <button
              type="button"
              className="relative shrink-0 whitespace-nowrap rounded-full bg-surface-2 border border-border px-3 py-1.5 text-sm font-medium before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-['']"
              onClick={() => void updateReminders((cur) => ({ ...cur, time: suggested }))}
            >
              Use {formatClock(suggested)}
            </button>
          </div>
        )}
      </div>

      {r.days.length > 0 && (
        <Collapsible
          title="Time for each day"
          subtitle={orderedDays(weekStart).some((d) => r.dayTimes[d]) ? "Some days have their own time" : "Same time every day"}
          defaultOpen={orderedDays(weekStart).some((d) => r.dayTimes[d])}
        >
          <div className="space-y-2.5">
            <p className="text-xs text-muted">The Reminder time above is used for any day without its own time.</p>
            {orderedDays(weekStart)
              .filter((d) => r.days.includes(d))
              .map((d) => (
                <div key={d} className="flex items-center justify-between gap-3">
                  <label className="flex min-h-11 flex-1 items-center justify-between gap-3">
                    <span className="font-semibold">{DAY_SHORT[d]}</span>
                    <input
                      className="field-compact"
                      type="time"
                      aria-label={`Time on ${DAY_SHORT[d]}`}
                      value={r.dayTimes[d] ?? r.time}
                      onChange={(e) => {
                        const t = e.target.value;
                        if (isValidTime(t)) void updateReminders((cur) => ({ ...cur, dayTimes: { ...cur.dayTimes, [d]: t } }));
                      }}
                    />
                  </label>
                  {r.dayTimes[d] && (
                      <button
                        type="button"
                        className="chip shrink-0 py-1.5"
                        onClick={() =>
                          void updateReminders((cur) => {
                            const dayTimes = { ...cur.dayTimes };
                            delete dayTimes[d];
                            return { ...cur, dayTimes };
                          })
                        }
                      >
                        Default
                      </button>
                    )}
                </div>
              ))}
          </div>
        </Collapsible>
      )}

      <div className="rounded-xl border border-border divide-y divide-border">
        <PrefRow label="Rest timer alerts" hint="Ping this phone when rest ends with Lift closed">
          <PrefSwitch label="Rest timer alerts" checked={restPushOn} onChange={toggleRestPush} />
        </PrefRow>
        <PrefRow label="You're behind nudge" hint="Late in the week, if a muscle is short of its set target">
          <PrefSwitch label="You're behind nudge" checked={r.behindNudge} onChange={(v) => void updateReminders((cur) => ({ ...cur, behindNudge: v }))} />
        </PrefRow>
      </div>

      <p className="text-sm" aria-live="polite">
        {r.days.length === 0 && marked.length === 0 ? (
          <span className="text-muted">Plan a day in Weekly Plan to get reminders.</span>
        ) : next ? (
          <>
            Next reminder <span className="font-semibold">{formatNext(next, now)}</span>
          </>
        ) : (
          <span className="text-muted">No reminder in the next week.</span>
        )}
      </p>

      <button
        type="button"
        className="min-h-11 w-full rounded-xl bg-surface-2 text-sm font-semibold disabled:opacity-50"
        disabled={pushBusy}
        onClick={() => void togglePush()}
      >
        {pushOn ? "Turn off notifications" : "Enable notifications"}
      </button>
      {notice && (
        <p className="text-xs text-muted" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
