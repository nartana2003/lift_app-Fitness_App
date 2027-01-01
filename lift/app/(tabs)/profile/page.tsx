"use client";

import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { PageHeader } from "@/components/PageHeader";
import { Collapsible } from "@/components/Collapsible";
import { PrefGroup, PrefRow, Segmented, Switch } from "@/components/PreferenceControls";
import { ReminderSettings } from "@/components/ReminderSettings";
import { FeedbackForm, feedbackUser, useNewFeedbackReply } from "@/components/FeedbackForm";
import { DEFAULT_REMINDERS, formatNext, localDateKey, nextReminder, useMarkedGymDates, useMarkedReminderTimes } from "@/lib/reminders";
import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { setRestSec } from "@/lib/workout";
import { fmtClock } from "@/lib/restTimer";
import { bmiDotPercent } from "@/lib/bmiScale";
import { useProfileForm } from "@/lib/useProfileForm";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { bmi,bmiLabel, saveMeasurement } from "@/lib/measurements";
import { DEFAULT_SETTINGS, saveSettings, saveTheme } from "@/lib/settings";
import { loadProfileLocal } from "@/lib/profileScreen";
import { loadFeedbackList } from "@/lib/feedback/listCache";
import { normalizeTheme, THEME_LABELS, THEME_PREFS } from "@/lib/theme";
import { cmToFtIn, dispNum, fromDisplay, ftInToCm } from "@/lib/units";
import { confirmDialog } from "@/components/ConfirmDialog";
import { nothingUnsent } from "@/lib/offline/owner";
import { useCoachAccess } from "@/lib/useCoachAccess";

const ICONS = {
  body: "M12 3.5a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM7 9h10M9.5 9v4l-1 7.5M14.5 9v4l1 7.5",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8",
  dumbbell: "M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11",
  split: "M4 6h7M4 12h7M4 18h7M15 6h5M15 12h5M15 18h5",
  bell: "M6 16V11a6 6 0 1112 0v5l1.5 2h-15L6 16zM10 20.5a2 2 0 004 0",
  chat: "M4 5h16v11H9l-5 4V5zM8 9.5h8M8 12.5h5",
  apple: "M12 8c-2-2-7-1.5-7 4 0 4.5 3 8.5 5 8.5 1 0 1.2-.5 2-.5s1 .5 2 .5c2 0 5-4 5-8.5 0-5.5-5-6-7-4zM12 8c0-2 1-4 3-4.5",
} as const;

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

export default function ProfilePage() {
  const router = useRouter();
  const foodAi = useCoachAccess();
  // Everything shown from this device, read in one live query so it all appears at once.
  const today = localDateKey(new Date());
  const local = useLiveQuery(() => loadProfileLocal(today), [today]);
  const { unit, weekStart, suggestions, rirPrompt } = local?.settings ?? DEFAULT_SETTINGS;
  const theme = normalizeTheme(local?.settings.theme);
  const reminders = local?.reminders ?? DEFAULT_REMINDERS;
  const markedDates = useMarkedGymDates(today);
  const markedTimes = useMarkedReminderTimes(today);
  const now = new Date();
  const nextRem = nextReminder(reminders, now, markedDates, markedTimes);
  const reminderSub = nextRem
    ? `Next: ${formatNext(nextRem, now)}`
    : reminders.days.length === 0 && markedDates.length === 0
      ? "Off"
      : "No reminder in the next week";
  const avatar = local?.avatar ?? null;
  const latestHeight = local?.height;
  const latestWeight = local?.weight;
  const [height, setHeight] = useState("");
  const [heightFt, setHeightFt] = useState("");
  const [heightIn, setHeightIn] = useState("");
  const [weight, setWeight] = useState("");
  // The rest timer picked here, shown before the saved value catches up.
  const [restPick, setRestPick] = useState<number | null>(null);
  const rest = restPick ?? local?.rest ?? 90;
  // The feedback push opens /profile?feedback=open.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const newReply = useNewFeedbackReply();
  useEffect(() => setFeedbackOpen(new URLSearchParams(window.location.search).get("feedback") === "open"), []);
  const [status, setStatus] = useState<string | null>(null);

  const flash = useCallback((msg: string) => {
    setStatus(msg);
    setTimeout(() => setStatus((cur) => (cur === msg ? null : cur)), 2000);
  }, []);

  // Name, email and the rest are edited on Edit profile; this page shows them.
  const { profile, ready, signedIn } = useProfileForm(flash);
  // The page body waits for the profile and the device data together, then appears in one go.
  const loaded = ready && local !== undefined;

  useEffect(() => {
    // Start the feedback list now: the server reads Supabase and GitHub, so it is ready by the time Feedback is opened.
    void feedbackUser().then((u) => {
      if (u !== null) void loadFeedbackList(u);
    });
  }, []);

  // Before paint, so the first frame with data already has the stats row (no row popping in).
  const heightValue = latestHeight?.value;
  const weightValue = latestWeight?.value;
  useLayoutEffect(() => {
    if (heightValue !== undefined) {
      setHeight(String(heightValue));
      const { ft, inches } = cmToFtIn(heightValue);
      setHeightFt(String(ft));
      setHeightIn(String(inches));
    }
    if (weightValue !== undefined) setWeight(String(dispNum(weightValue, unit)));
  }, [heightValue, weightValue, unit]);

  const num = (s: string) => Number(s.replace(",", "."));

  // Height is stored in cm; with lb it is typed as feet and inches.
  const ftOk = heightFt.trim() !== "" && Number.isFinite(num(heightFt)) && num(heightFt) >= 1;
  const inOk = heightIn.trim() !== "" && Number.isFinite(num(heightIn)) && num(heightIn) >= 0;
  const h = unit === "lb" ? (ftOk && inOk ? ftInToCm(num(heightFt), num(heightIn)) : 0) : num(height);

  /** Height and weight are measurements, so they're saved when you leave the field. */
  async function commitHeight() {
    // With lb, compare the typed feet and inches with what the saved cm shows, so a blur without an edit saves nothing.
    const saved = cmToFtIn(latestHeight?.value ?? 0);
    const changed = unit === "lb" ? num(heightFt) !== saved.ft || num(heightIn) !== saved.inches : h !== latestHeight?.value;
    if (h > 0 && changed) {
      await saveMeasurement("height", h);
      flash("Height saved");
    }
  }

  async function signOut() {
    // Unsynced changes stay on this device, but they block another account from signing in here, so ask first.
    if (!(await nothingUnsent())) {
      const ok = await confirmDialog({
        title: "Sign out with unsynced changes?",
        body: "Some changes are not synced yet. They stay on this device, and another account cannot sign in here until they sync.",
        confirmLabel: "Sign out",
        destructive: true,
      });
      if (!ok) return;
    }
    await supabaseBrowser().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  async function commitWeight() {
    const kg = Math.round(fromDisplay(num(weight), unit) * 100) / 100;
    if (kg > 0 && Math.abs(kg - (latestWeight?.value ?? 0)) > 0.01) {
      await saveMeasurement("body_weight", kg);
      flash("Weight logged");
    }
  }

  const w = fromDisplay(num(weight), unit);
  const b = h > 0 && w > 0 ? bmi(w, h) : 0;
  const dot = bmiDotPercent(b);

  const prefSummary = `${unit} · Week starts ${weekStart === 1 ? "Monday" : "Sunday"} · Rest ${fmtClock(rest)} · ${THEME_LABELS[theme]} theme`;
  const bodySummary = [h > 0 ? (unit === "lb" ? `${cmToFtIn(h).ft} ft ${cmToFtIn(h).inches} in` : `${h} cm`) : null, num(weight) > 0 ? `${num(weight)} ${unit}` : null, b > 0 ? `BMI ${b}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageHeader
        title="Profile"
        right={<span className={`text-xs text-muted transition-opacity ${status ? "opacity-100" : "opacity-0"}`}>{status ?? ""}</span>}
      />

      <div className="flex items-center gap-3 mb-4">
        <ProfileAvatar avatar={avatar} name={profile.name} loaded={loaded} href="/profile/edit" className="size-14 text-xl" onError={flash} />
        {loaded ? (
          <Link href="/profile/edit" tabIndex={-1} className="min-w-0 flex-1">
            <p className="text-lg font-bold truncate">{profile.name.trim() || "Add your name"}</p>
            <p className="text-xs text-muted truncate">{profile.email || (supabaseConfigured ? "Not signed in" : "Saved on this device")}</p>
          </Link>
        ) : (
          <div className="min-w-0 flex-1 space-y-2" aria-hidden data-testid="profile-skeleton">
            <div className="h-5 w-32 rounded bg-surface-2" />
            <div className="h-3 w-44 rounded bg-surface-2" />
          </div>
        )}
        {/* A small pill; the 44px-tall link around it is the tap target. */}
        <Link href="/profile/edit" aria-label="Edit profile" className="-my-1.5 flex h-11 shrink-0 items-center">
          <span className="flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold">
            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
            </svg>
            Edit
          </span>
        </Link>
      </div>

      {loaded && (
      <>
      <div className="card mb-2 overflow-hidden">
      <Collapsible grouped title="Body" icon={<Icon d={ICONS.body} />} subtitle={bodySummary || "Height and weight"}>
        <div className="rounded-xl border border-border divide-y divide-border">
          <div className="grid grid-cols-2 gap-3 px-3.5 py-2">
            <label className="block" data-testid="body-height">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-muted">Height</span>
              <span className="flex min-h-11 items-center gap-1.5" data-testid="height-hit">
                {unit === "lb" ? (
                  <>
                    <span className="field-compact flex w-[4.25rem] items-center gap-1 px-2! py-1! focus-within:border-accent">
                      <input
                        className="min-w-0 flex-1 bg-transparent text-right text-base outline-none"
                        inputMode="numeric"
                        placeholder="5"
                        aria-label="Height (ft)"
                        value={heightFt}
                        onChange={(e) => setHeightFt(e.target.value)}
                        onBlur={commitHeight}
                      />
                      <span className="shrink-0 whitespace-nowrap text-sm text-muted">ft</span>
                    </span>
                    <span className="field-compact flex w-[4.25rem] items-center gap-1 px-2! py-1! focus-within:border-accent">
                      <input
                        className="min-w-0 flex-1 bg-transparent text-right text-base outline-none"
                        inputMode="decimal"
                        placeholder="9"
                        aria-label="Height (in)"
                        value={heightIn}
                        onChange={(e) => setHeightIn(e.target.value)}
                        onBlur={commitHeight}
                      />
                      <span className="shrink-0 whitespace-nowrap text-sm text-muted">in</span>
                    </span>
                  </>
                ) : (
                  <span className="field-compact flex w-24 items-center gap-1 px-2! py-1! focus-within:border-accent">
                    <input
                      className="min-w-0 flex-1 bg-transparent text-right text-base outline-none"
                      inputMode="decimal"
                      placeholder="175"
                      aria-label="Height (cm)"
                      value={height}
                      onChange={(e) => setHeight(e.target.value)}
                      onBlur={commitHeight}
                    />
                    <span className="shrink-0 whitespace-nowrap text-sm text-muted">cm</span>
                  </span>
                )}
              </span>
            </label>
            <label className="block" data-testid="body-weight">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-muted">Weight</span>
              <span className="flex min-h-11 items-center" data-testid="weight-hit">
                <span className="field-compact flex w-24 items-center gap-1 px-2! py-1! focus-within:border-accent">
                  <input
                    className="min-w-0 flex-1 bg-transparent text-right text-base outline-none"
                    inputMode="decimal"
                    placeholder="70"
                    aria-label={`Weight (${unit})`}
                    value={weight}
                    onChange={(e) => setWeight(e.target.value)}
                    onBlur={commitWeight}
                  />
                  <span className="shrink-0 whitespace-nowrap text-sm text-muted">{unit}</span>
                </span>
              </span>
            </label>
          </div>
          <div className="px-3.5 py-3" data-testid="bmi-block">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold">BMI</span>
              {b > 0 ? (
                <span>
                  <span className="font-semibold">{b}</span> <span className="text-muted">· {bmiLabel(b)}</span>
                </span>
              ) : (
                <span className="text-muted">—</span>
              )}
            </div>
            {dot !== null && (
              <>
                <div className="relative mx-1.5 mb-2 mt-3 h-1.5 rounded-full bg-border" data-testid="bmi-bar">
                  <span
                    className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-accent ring-1 ring-accent"
                    style={{ left: `${dot}%` }}
                    data-testid="bmi-dot"
                  />
                </div>
                <div className="relative mx-1.5 h-4 text-[11px] text-muted" aria-hidden>
                  <span className="absolute left-0">Under</span>
                  <span className="absolute -translate-x-1/2" style={{ left: "33.75%" }}>Healthy</span>
                  <span className="absolute right-0">Over</span>
                </div>
              </>
            )}
          </div>
        </div>
        <p className="mt-2 text-[11px] text-muted">Changing weight adds an entry to Progress, Measurements.</p>
      </Collapsible>

      <Collapsible grouped title="Reminders" icon={<Icon d={ICONS.bell} />} subtitle={reminderSub}>
        <ReminderSettings />
      </Collapsible>

      <Collapsible grouped title="Preferences" icon={<Icon d={ICONS.sliders} />} subtitle={prefSummary}>
        <PrefGroup label="General">
          <PrefRow label="Weight unit">
            <Segmented
              label="Weight unit"
              value={unit}
              options={[
                { value: "kg", label: "kg", ariaLabel: "Kilograms (kg)" },
                { value: "lb", label: "lb", ariaLabel: "Pounds (lb)" },
              ]}
              onChange={(u) => saveSettings({ unit: u })}
            />
          </PrefRow>
          <PrefRow label="Week starts on">
            <Segmented
              label="Week starts on"
              value={weekStart}
              options={[
                { value: 1, label: "Mon", ariaLabel: "Monday" },
                { value: 0, label: "Sun", ariaLabel: "Sunday" },
              ]}
              onChange={(d) => saveSettings({ weekStart: d })}
            />
          </PrefRow>
          <PrefRow label="Theme">
            <Segmented
              label="Theme"
              value={theme}
              options={THEME_PREFS.map((t) => ({ value: t, label: THEME_LABELS[t] }))}
              onChange={(t) => saveTheme(t)}
            />
          </PrefRow>
        </PrefGroup>
        <PrefGroup label="Workout">
          <PrefRow label="Workout suggestions" hint="Last time and target weights">
            <Switch label="Workout suggestions" checked={suggestions} onChange={(on) => saveSettings({ suggestions: on })} />
          </PrefRow>
          <PrefRow label="Rate effort after each set" hint="Ask how many reps you had left (RIR)">
            <Switch label="Rate effort after each set" checked={rirPrompt} onChange={(on) => saveSettings({ rirPrompt: on })} />
          </PrefRow>
          <label className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2">
            <span className="min-w-0">
              <span className="block text-sm font-semibold">Default rest timer</span>
              <span className="block text-[11px] text-muted">Used for every exercise unless you change it</span>
            </span>
            <select
              className="field w-auto shrink-0 rounded-lg !py-1.5 text-sm"
              value={rest}
              onChange={async (e) => {
                const v = Number(e.target.value);
                setRestPick(v);
                await setRestSec(null, v);
              }}
            >
              {[30, 45, 60, 75, 90, 120, 150, 180, 240, 300].map((s) => (
                <option key={s} value={s}>{fmtClock(s)}</option>
              ))}
            </select>
          </label>
        </PrefGroup>
      </Collapsible>

      {foodAi && (
        <Collapsible grouped title="Food AI" icon={<Icon d={ICONS.apple} />} subtitle="What you correct">
          <Link href="/profile/food-ai" className="flex min-h-[52px] items-center justify-between gap-3 rounded-xl border border-border px-3.5 py-2">
            <span>
              <span className="block text-sm font-semibold">Fixes</span>
              <span className="block text-[11px] text-muted">What you correct most</span>
            </span>
            <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m9 5 7 7-7 7" />
            </svg>
          </Link>
        </Collapsible>
      )}

      <Collapsible key={feedbackOpen ? "open" : "closed"} defaultOpen={feedbackOpen} grouped flag={newReply ? "new reply" : undefined} title="Feedback" icon={<Icon d={ICONS.chat} />} subtitle="Ideas, bugs or anything else">
        <FeedbackForm />
      </Collapsible>
      </div>

      {supabaseConfigured && signedIn && (
        <button
          className="btn-ghost w-full text-bad"
          onClick={signOut}
        >
          Sign out
        </button>
      )}
      </>
      )}
    </>
  );
}
