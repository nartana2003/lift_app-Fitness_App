"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useSettings } from "@/lib/settings";
import {
  DAY_SHORT,
  formatClock,
  isValidTime,
  formatNext,
  leadTime,
  nextReminder,
  localDateKey,
  orderedDays,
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
import { PrefGroup, PrefRow, Switch as PrefSwitch } from "@/components/PreferenceControls";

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

/** Profile → Reminders: time and alerts. Saves on change. */
export function ReminderSettings() {
  const r = useReminders();
  const { weekStart } = useSettings();
  const [notice, setNotice] = useState<string | null>(null);
  const now = new Date();
  const marked = useMarkedGymDates(localDateKey(now));
  const next = nextReminder(r, now, marked, useMarkedReminderTimes(localDateKey(now)));
  const starts = useRecentWorkoutStarts();
  const usual = usualStartTime(starts, { now });
  const suggested = usual ? leadTime(usual) : null;
  const infoId = useId();
  const [infoOpen, setInfoOpen] = useState(false);
  const infoWrap = useRef<HTMLSpanElement>(null);
  const infoBtn = useRef<HTMLButtonElement>(null);
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const restPushOn = useRestPushEnabled();

  // Close the info popover on an outside tap or Escape (Escape returns focus to the button).
  useEffect(() => {
    if (!infoOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!infoWrap.current?.contains(e.target as Node)) setInfoOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setInfoOpen(false);
      infoBtn.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [infoOpen]);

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
      <PrefGroup label="Reminder time">
        <PrefRow label="Time">
          <input
            className="field-compact w-24 px-2! py-1! text-center"
            type="time"
            aria-label="Reminder time"
            value={r.time}
            onChange={(e) => {
              const t = e.target.value;
              if (isValidTime(t)) void updateReminders((cur) => ({ ...cur, time: t }));
            }}
          />
        </PrefRow>
      </PrefGroup>

      {usual && suggested && (
        <div className="-mt-1 flex flex-wrap items-center gap-2 px-1 text-sm text-muted">
          <span>Suggested</span>
          <span ref={infoWrap} className="relative flex items-center">
            <button
              ref={infoBtn}
              type="button"
              aria-label="About suggested times"
              aria-expanded={infoOpen}
              aria-controls={infoId}
              onClick={() => setInfoOpen((o) => !o)}
              className="-m-[13px] p-[13px] text-muted"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5" />
                <path d="M12 8h.01" />
              </svg>
            </button>
            {infoOpen && (
              <div
                id={infoId}
                role="note"
                className="absolute left-0 top-full z-20 mt-3 w-60 rounded-xl border border-border bg-surface p-3 text-sm text-text shadow-md"
              >
                You usually start around {formatClock(usual)}. The suggestion is 30 minutes before that.
              </div>
            )}
          </span>
          {[suggested, usual].map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={r.time === t}
              className={`${r.time === t ? "chip-on" : "chip text-text"} relative before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']`}
              onClick={() => void updateReminders((cur) => ({ ...cur, time: t }))}
            >
              {formatClock(t)}
            </button>
          ))}
        </div>
      )}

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

      <PrefGroup label="Notifications">
        <PrefRow label="Workout reminders">
          <PrefSwitch label="Workout reminders" checked={pushOn} disabled={pushBusy} onChange={() => void togglePush()} />
        </PrefRow>
        <PrefRow label="Rest timer alerts">
          <PrefSwitch label="Rest timer alerts" checked={restPushOn} onChange={toggleRestPush} />
        </PrefRow>
      </PrefGroup>

      <p className="text-[11px] text-muted">
        Rest alerts ping this phone when rest ends with Lift closed. Reminders follow the days you plan in Weekly Plan.
      </p>
      <p className="text-sm text-muted" aria-live="polite">
        {next ? (
          <>
            Next reminder: <span className="font-semibold text-text">{formatNext(next, now)}</span>
          </>
        ) : r.days.length === 0 && marked.length === 0 ? (
          "Plan a day in Weekly Plan to get reminders."
        ) : (
          "No reminder in the next week."
        )}
      </p>
      {notice && (
        <p className="text-xs text-muted" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
