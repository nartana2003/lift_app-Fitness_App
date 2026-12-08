"use client";

import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { PageHeader } from "@/components/PageHeader";
import { Collapsible } from "@/components/Collapsible";
import { ReminderSettings } from "@/components/ReminderSettings";
import { FeedbackForm, feedbackUser } from "@/components/FeedbackForm";
import { DEFAULT_REMINDERS, localDateKey, reminderSummary } from "@/lib/reminders";
import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { setRestSec } from "@/lib/workout";
import { fmtClock } from "@/lib/restTimer";
import { ageFrom } from "@/lib/profile";
import { useProfileForm } from "@/lib/useProfileForm";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { bmi,bmiLabel, saveMeasurement } from "@/lib/measurements";
import { DEFAULT_SETTINGS, saveSettings, saveTheme } from "@/lib/settings";
import { loadProfileLocal } from "@/lib/profileScreen";
import { loadFeedbackList } from "@/lib/feedback/listCache";
import { normalizeTheme, THEME_LABELS, THEME_PREFS } from "@/lib/theme";
import { dispNum, fromDisplay } from "@/lib/units";

const ICONS = {
  body: "M12 3.5a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM7 9h10M9.5 9v4l-1 7.5M14.5 9v4l1 7.5",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8",
  dumbbell: "M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11",
  split: "M4 6h7M4 12h7M4 18h7M15 6h5M15 12h5M15 18h5",
  bell: "M6 16V11a6 6 0 1112 0v5l1.5 2h-15L6 16zM10 20.5a2 2 0 004 0",
  chat: "M4 5h16v11H9l-5 4V5zM8 9.5h8M8 12.5h5",
} as const;

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

export default function ProfilePage() {
  const router = useRouter();
  // Everything shown from this device, read in one live query so it all appears at once.
  const today = localDateKey(new Date());
  const local = useLiveQuery(() => loadProfileLocal(today), [today]);
  const { unit, weekStart, suggestions, rirPrompt } = local?.settings ?? DEFAULT_SETTINGS;
  const theme = normalizeTheme(local?.settings.theme);
  const reminders = local?.reminders ?? DEFAULT_REMINDERS;
  const plannedDates = local?.plannedDates ?? [];
  const avatar = local?.avatar ?? null;
  const latestHeight = local?.height;
  const latestWeight = local?.weight;
  const [height, setHeight] = useState("");
  const [weight, setWeight] = useState("");
  // The rest timer picked here, shown before the saved value catches up.
  const [restPick, setRestPick] = useState<number | null>(null);
  const rest = restPick ?? local?.rest ?? 90;
  // The feedback push opens /profile?feedback=open.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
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
    if (heightValue !== undefined) setHeight(String(heightValue));
    if (weightValue !== undefined) setWeight(String(dispNum(weightValue, unit)));
  }, [heightValue, weightValue, unit]);

  const num = (s: string) => Number(s.replace(",", "."));

  /** Height and weight are measurements, so they're saved when you leave the field. */
  async function commitHeight() {
    const v = num(height);
    if (v > 0 && v !== latestHeight?.value) {
      await saveMeasurement("height", v);
      flash("Height saved");
    }
  }

  async function commitWeight() {
    const kg = Math.round(fromDisplay(num(weight), unit) * 100) / 100;
    if (kg > 0 && Math.abs(kg - (latestWeight?.value ?? 0)) > 0.01) {
      await saveMeasurement("body_weight", kg);
      flash("Weight logged");
    }
  }

  const h = num(height);
  const w = fromDisplay(num(weight), unit);
  const b = h > 0 && w > 0 ? bmi(w, h) : 0;
  const age = ageFrom(profile.birth_date);

  const prefSummary = `${unit} · Week starts ${weekStart === 1 ? "Monday" : "Sunday"} · Rest ${fmtClock(rest)} · ${THEME_LABELS[theme]} theme`;
  const bodySummary = [h > 0 ? `${h} cm` : null, num(weight) > 0 ? `${num(weight)} ${unit}` : null, b > 0 ? `BMI ${b}` : null]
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
      {(num(weight) > 0 || h > 0 || age !== null) && (
        <div className="grid grid-cols-3 gap-2 text-center mb-4">
          <Stat label="Weight" value={num(weight) > 0 ? `${num(weight)} ${unit}` : "—"} />
          <Stat label="Height" value={h > 0 ? `${h} cm` : "—"} />
          <Stat label={b > 0 ? "BMI" : "Age"} value={b > 0 ? String(b) : age !== null ? `${age}` : "—"} />
        </div>
      )}

      <div className="card mb-2 overflow-hidden">
      <Collapsible grouped title="Body" icon={<Icon d={ICONS.body} />} subtitle={bodySummary || "Height and weight"}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Height (cm)">
            <input className="field" inputMode="decimal" placeholder="175" value={height} onChange={(e) => setHeight(e.target.value)} onBlur={commitHeight} />
          </Field>
          <Field label={`Weight (${unit})`}>
            <input className="field" inputMode="decimal" placeholder="70" value={weight} onChange={(e) => setWeight(e.target.value)} onBlur={commitWeight} />
          </Field>
        </div>
        {b > 0 && (
          <p className="text-sm">
            BMI <span className="font-semibold">{b}</span> <span className="text-muted">· {bmiLabel(b)}</span>
          </p>
        )}
        <p className="text-xs text-muted">Changing your weight adds an entry to Progress → Measurements, so you can track it over time.</p>
      </Collapsible>

      <Collapsible grouped title="Reminders" icon={<Icon d={ICONS.bell} />} subtitle={reminderSummary(reminders, weekStart, plannedDates.length)}>
        <ReminderSettings />
      </Collapsible>

      <Collapsible grouped title="Preferences" icon={<Icon d={ICONS.sliders} />} subtitle={prefSummary}>
        <div>
          <span className="font-semibold block mb-2">Weight unit</span>
          <div className="grid grid-cols-2 gap-2">
            {(["kg", "lb"] as const).map((u) => (
              <button key={u} className={unit === u ? "chip-on justify-center py-2" : "chip justify-center py-2"} onClick={() => saveSettings({ unit: u })}>
                {u === "kg" ? "Kilograms (kg)" : "Pounds (lb)"}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="font-semibold block mb-2">Week starts on</span>
          <div className="grid grid-cols-2 gap-2">
            {([1, 0] as const).map((d) => (
              <button key={d} className={weekStart === d ? "chip-on justify-center py-2" : "chip justify-center py-2"} onClick={() => saveSettings({ weekStart: d })}>
                {d === 1 ? "Monday" : "Sunday"}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="font-semibold block mb-2">Theme</span>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
            {THEME_PREFS.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={theme === t}
                className={theme === t ? "chip-on justify-center py-2" : "chip justify-center py-2"}
                onClick={() => saveTheme(t)}
              >
                {THEME_LABELS[t]}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="font-semibold block mb-2">Workout suggestions</span>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Workout suggestions">
            {([true, false] as const).map((on) => (
              <button
                key={String(on)}
                type="button"
                role="radio"
                aria-checked={suggestions === on}
                className={suggestions === on ? "chip-on justify-center py-2" : "chip justify-center py-2"}
                onClick={() => saveSettings({ suggestions: on })}
              >
                {on ? "On" : "Off"}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="font-semibold block">Rate effort after each set</span>
          <span className="text-xs text-muted block mb-2">Ask how many reps you had left (RIR)</span>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Rate effort after each set">
            {([true, false] as const).map((on) => (
              <button
                key={String(on)}
                type="button"
                role="radio"
                aria-checked={rirPrompt === on}
                className={rirPrompt === on ? "chip-on justify-center py-2" : "chip justify-center py-2"}
                onClick={() => saveSettings({ rirPrompt: on })}
              >
                {on ? "On" : "Off"}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-center justify-between gap-3">
          <span>
            <span className="font-semibold block">Default rest timer</span>
            <span className="text-xs text-muted">Used for every exercise unless you change it</span>
          </span>
          <select
            className="field w-auto"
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
      </Collapsible>

      <Collapsible key={feedbackOpen ? "open" : "closed"} defaultOpen={feedbackOpen} grouped title="Feedback" icon={<Icon d={ICONS.chat} />} subtitle="Ideas, bugs or anything else">
        <FeedbackForm />
      </Collapsible>
      </div>

      {supabaseConfigured && signedIn && (
        <button
          className="btn-ghost w-full text-bad"
          onClick={async () => {
            await supabaseBrowser().auth.signOut();
            router.replace("/login");
            router.refresh();
          }}
        >
          Sign out
        </button>
      )}
      </>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs text-muted mb-1">{label}</span>
      {children}
    </label>
  );
}
