"use client";

// First-time setup (one page) and Edit goal (shows where the number comes from).
// Only rendered once the food settings have loaded, so a save never replaces unseen ones.
import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { fmtValue, typedNumber } from "@/lib/food/day";
import { ACTIVITY, ACTIVITY_DAYS, activityFromWorkouts, goalPercent, heightOk, leastGoal, MAX_AGE, MIN_AGE, weightOk, workedOut, type Body } from "@/lib/food/goals";
import { answerGoal, saveFoodSettings, type FoodSettings } from "@/lib/food/log";
import { ageOn } from "@/lib/food/targets";
import { GOAL_LABELS, type GoalType } from "@/lib/goals";
import { latestMeasurement, saveMeasurement } from "@/lib/measurements";
import { db, type ActivityLevel } from "@/lib/offline/db";
import { emptyProfile, loadProfileStatus, saveProfile, type Gender, type Profile } from "@/lib/profile";
import { useSettings } from "@/lib/settings";
import { fromDisplay, toDisplay } from "@/lib/units";
import { GoalLearning, useGoalCheck } from "./GoalCheck";
import { Icon, Screen } from "./parts";

/** The profile (and whether it can be trusted) and the latest weight and height. */
export function useBody(settingsLoaded: boolean) {
  const [loaded, setLoaded] = useState<{ profile: Profile; reliable: boolean }>();
  useEffect(() => {
    let live = true;
    loadProfileStatus()
      // A failed re-read never replaces a profile that was read properly.
      .then((p) => live && setLoaded((old) => (old?.reliable && !p.reliable ? old : { profile: p.profile, reliable: p.reliable })))
      .catch(() => live && setLoaded((old) => old ?? { profile: emptyProfile(), reliable: false }));
    return () => {
      live = false;
    };
    // Read again once the settings have arrived: by then the sign-in is ready.
  }, [settingsLoaded]);
  const measured = useLiveQuery(async () => ({
    weight: (await latestMeasurement("body_weight"))?.value,
    height: (await latestMeasurement("height"))?.value,
  }));
  const profile = loaded?.profile ?? emptyProfile();
  const body: Body = { gender: profile.gender, birth_date: profile.birth_date, ...measured };
  return {
    ready: loaded !== undefined && measured !== undefined,
    body,
    profile,
    reliable: !!loaded?.reliable,
    setProfile: (next: Profile) => setLoaded({ profile: next, reliable: true }),
  };
}

export type BodyState = ReturnType<typeof useBody>;

const SEX: readonly { key: Gender; label: string }[] = [
  { key: "male", label: "Male" },
  { key: "female", label: "Female" },
  { key: "other", label: "Other" },
  { key: "prefer_not", label: "Prefer not to say" },
];

/** A target as typed: whole, above zero, within what the server takes. Commas group thousands here. */
const target = (text: string, max: number) => {
  const n = Math.round(typedNumber(text.replace(/,/g, "")) ?? 0);
  return n > 0 && n <= max ? n : undefined;
};

type Props = {
  setup: boolean;
  settings: FoodSettings;
  state: BodyState;
  goalType: GoalType;
  today: string;
  onClose: () => void;
  onSupplements?: () => void;
  onNutrients?: () => void;
};

export function GoalScreen(props: Props) {
  // The form takes its starting values once, so it waits for the profile and measurements.
  if (!props.state.ready)
    return (
      <Screen title={props.setup ? "Set up Food" : "Edit goal"} onBack={props.onClose}>
        <p className="text-sm text-muted">Loading your details.</p>
      </Screen>
    );
  return <GoalForm {...props} />;
}

function GoalForm({ setup, settings, state, goalType, today, onClose, onSupplements, onNutrients }: Props) {
  const { body, profile, reliable, setProfile } = state;
  const { unit } = useSettings();
  const check = useGoalCheck(settings, state, goalType, today);
  // Null: not picked here, so the stored one stands.
  const [picked, setActivity] = useState<ActivityLevel | null>(null);
  const suggested = useLiveQuery(async () => {
    const since = new Date(Date.now() - ACTIVITY_DAYS * 864e5).toISOString();
    const recent = await db.workouts.where("started_at").above(since).toArray();
    const first = await db.workouts.orderBy("started_at").first();
    return activityFromWorkouts(recent.filter((w) => w.ended_at).map((w) => w.started_at), first?.started_at);
  });
  const activity = picked ?? settings.activity ?? suggested?.level ?? "light";
  const [choosing, setChoosing] = useState(false);
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [gender, setGender] = useState<Gender | "">("");
  const [birth, setBirth] = useState("");
  // Undefined: untouched, showing what is stored, and not written on save. Null: follow the worked-out value.
  const [kcal, setKcal] = useState<string | null>();
  const [protein, setProtein] = useState<string | null>();
  const storedText = (goal: number | null) => (goal === null ? null : String(goal));
  const kcalOwn = kcal === undefined ? storedText(settings.kcal_goal) : kcal;
  const proteinOwn = protein === undefined ? storedText(settings.protein_goal) : protein;
  // Asked only while the app does not have it (sync can bring it late). A field
  // already filled in stays, so it never vanishes while being typed in.
  const missing = {
    weight: !!weight || !weightOk(body.weight),
    height: !!height || !heightOk(body.height),
    gender: !!gender || (reliable && !profile.gender),
    birth: !!birth || (reliable && !profile.birth_date),
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const working = useRef(false);

  const typedWeight = missing.weight ? typedNumber(weight) : undefined;
  // Typed in the user's unit, stored in kg like every measurement.
  const newWeight = typedWeight === undefined ? undefined : Math.round(fromDisplay(typedWeight, unit) * 100) / 100;
  const newHeight = missing.height ? typedNumber(height) : undefined;
  const now: Body = {
    gender: missing.gender ? gender : body.gender,
    birth_date: missing.birth ? birth : body.birth_date,
    weight: missing.weight ? newWeight : body.weight,
    height: missing.height ? newHeight : body.height,
  };
  const made = workedOut(now, activity, goalType, today);
  const kcalText = kcalOwn ?? (made.kcal === undefined ? "" : String(made.kcal));
  const proteinText = proteinOwn ?? (made.protein === undefined ? "" : String(made.protein));
  const age = ageOn(now.birth_date, today);
  const badBirth = missing.birth && !!birth && (birth > today || age === undefined || age >= MAX_AGE);
  const bad =
    badBirth ||
    (!!kcal?.trim() && target(kcal, 20_000) === undefined) ||
    (!!protein?.trim() && target(protein, 1000) === undefined) ||
    (!!weight.trim() && !weightOk(newWeight)) ||
    (!!height.trim() && !heightOk(newHeight));
  const percent = goalPercent(goalType);
  const least = leastGoal(now.gender);
  const typedKcal = kcalOwn === null ? undefined : target(kcalOwn, 20_000);
  const chosen = ACTIVITY.find((a) => a.key === activity)!;

  const why =
    now.gender === "other" || now.gender === "prefer_not"
      ? "Calories are only worked out for male or female. Type your own targets."
      : age !== undefined && age < MIN_AGE
        ? `Calories are only worked out from age ${MIN_AGE}. Type your own targets.`
        : !reliable && (!body.gender || !body.birth_date)
          ? "Your profile could not be loaded, so calories cannot be worked out. Type your own, or try again later."
          : made.kcal === undefined
            ? "Fill in the missing details to work out calories, or type your own."
            : made.raised && kcalOwn === null
              ? `Raised to ${fmtValue("kcal", made.kcal)}, the least Lift suggests. Talk to a doctor before eating less.`
              : "Worked out from your weight, height, age and training goal. Change it any time.";

  async function save() {
    if (working.current || bad) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      if (weightOk(newWeight)) await saveMeasurement("body_weight", newWeight);
      if (heightOk(newHeight)) await saveMeasurement("height", newHeight);
      const next = { ...profile, gender: missing.gender && gender ? gender : profile.gender, birth_date: missing.birth && birth ? birth : profile.birth_date };
      if (next.gender !== profile.gender || next.birth_date !== profile.birth_date) {
        // The device copy is written first; a slow network must not hold the screen.
        saveProfile(next, profile).catch(() => {});
        setProfile(next);
      }
      // Untouched fields are left out, so a change from another device is not undone.
      // A value equal to the worked-out one is left to follow it.
      const own = (text: string | null | undefined, max: number, worked: number | undefined) => {
        if (text === undefined) return undefined;
        const n = text === null ? undefined : target(text, max);
        return n === undefined || n === worked ? null : n;
      };
      const typed = kcal ? target(kcal, 20_000) : undefined;
      await saveFoodSettings({ activity: picked ?? (settings.activity === null ? activity : undefined), kcal_goal: own(kcal, 20_000, made.kcal), protein_goal: own(protein, 1000, made.protein) });
      const learned = check?.learned;
      if (!setup && learned && (learned.status === "ready" || learned.status === "right") && typed === learned.goal) await answerGoal({ date: today, used: typed });
      onClose();
    } catch {
      setError("Could not save. Check the numbers, then try again.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const chips = (
    <div role="group" aria-label="Activity level" className="flex flex-wrap gap-2">
      {ACTIVITY.map((a) => (
        <button
          key={a.key}
          type="button"
          aria-pressed={a.key === activity}
          className={`min-h-11 ${a.key === activity ? "chip-on" : "chip"}`}
          onClick={() => {
            setActivity(a.key);
            setChoosing(false);
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  );

  const field = (label: string, value: string, onChange: (v: string) => void, unit: string) => (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <span className="field flex items-center gap-2 focus-within:border-accent">
        <input aria-label={label} inputMode="decimal" className="min-w-0 flex-1 bg-transparent font-bold outline-none" value={value} onChange={(e) => onChange(e.target.value)} />
        <span className="text-sm text-muted">{unit}</span>
      </span>
    </label>
  );

  const asks = (missing.weight || missing.height || missing.gender || missing.birth) && (
    <div className="space-y-3">
      <h3 className="font-bold">About you</h3>
      {missing.weight && field("Weight", weight, setWeight, unit)}
      {missing.height && field("Height", height, setHeight, "cm")}
      {missing.gender && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Sex</span>
          <select className="field" value={gender} onChange={(e) => setGender(e.target.value as Gender | "")}>
            <option value="">Choose</option>
            {SEX.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {missing.birth && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Birth date</span>
          <input type="date" max={today} className="field" value={birth} onChange={(e) => setBirth(e.target.value)} />
        </label>
      )}
      {badBirth && <p className="text-sm text-bad">Check the date you were born.</p>}
    </div>
  );

  const suggestion = suggested && (
    <p className="text-sm text-muted">
      {suggested.level === activity ? "From your workouts" : `Your workouts suggest ${ACTIVITY.find((a) => a.key === suggested.level)!.label}`}: about {suggested.perWeek} a week.
      {suggested.level !== activity && (
        <button type="button" className="ml-2 min-h-11 font-semibold text-text underline" onClick={() => setActivity(suggested.level)}>
          Use this
        </button>
      )}
    </p>
  );

  // What setup takes from the rest of Lift, so it can be seen rather than assumed.
  const used = [
    !missing.weight && `${Math.round(toDisplay(body.weight!, unit) * 10) / 10} ${unit}`,
    !missing.height && `${body.height} cm`,
    !missing.gender && (profile.gender === "male" || profile.gender === "female") && profile.gender,
    !missing.birth && !!profile.birth_date && `born ${new Date(`${profile.birth_date}T12:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}`,
  ].filter(Boolean);

  const row = "flex items-center justify-between gap-3 py-3";

  return (
    <Screen
      title={setup ? "Set up Food" : "Edit goal"}
      onBack={onClose}
      footer={
        <button type="button" className="btn-primary flex-1" disabled={busy || bad} onClick={save}>
          {setup ? "Start logging" : "Save"}
        </button>
      }
    >
      {setup && (
        <>
          <h3 className="font-bold">How active are you?</h3>
          {chips}
          {suggestion}
        </>
      )}
      {setup && used.length > 0 && <p className="text-sm text-muted">From your Lift details: {used.join(", ")}. Change them in Profile.</p>}
      {asks}
      {!setup && (
        <div className="card divide-y divide-border px-4">
          <div className={row}>
            <span>
              <span className="block text-sm font-semibold">Resting energy</span>
              <span className="block text-xs text-muted">from weight, height, age</span>
            </span>
            <b>{made.resting === undefined ? "Not known" : fmtValue("kcal", made.resting)}</b>
          </div>
          <div>
            <button type="button" aria-expanded={choosing} className={`${row} w-full text-left`} onClick={() => setChoosing(!choosing)}>
              <span>
                <span className="block text-sm font-semibold">Activity</span>
                <span className="flex items-center gap-1 text-xs text-muted">
                  {chosen.label}
                  <Icon name="chevron" className="size-3" />
                </span>
              </span>
              <b>x {chosen.factor}</b>
            </button>
            {choosing && <div className="pb-3">{chips}</div>}
            {suggestion && <div className="pb-2">{suggestion}</div>}
          </div>
          <div className={row}>
            <span>
              <span className="block text-sm font-semibold">Goal</span>
              <span className="block text-xs text-muted">{GOAL_LABELS[goalType]}</span>
            </span>
            <b>
              {percent < 0 ? "" : "+"}
              {percent}%
            </b>
          </div>
          <label className={row}>
            <span>
              <span className="block text-sm font-semibold">Calories a day</span>
              <span className="block text-xs text-muted">Tap to type your own</span>
            </span>
            <input aria-label="Calories a day" inputMode="numeric" className="field-compact w-28 text-right text-xl font-bold" value={kcalText} onChange={(e) => setKcal(e.target.value)} />
          </label>
        </div>
      )}
      {!setup && <GoalLearning check={check} typed={target(kcalText, 20_000)} goalType={goalType} onUse={(n) => setKcal(String(n))} />}
      {setup ? (
        <div className="grid grid-cols-2 gap-2">
          {field("Calories a day", kcalText, setKcal, "kcal")}
          {field("Protein a day", proteinText, setProtein, "g")}
        </div>
      ) : (
        field("Protein", proteinText, setProtein, "g")
      )}
      {typedKcal !== undefined && typedKcal < least && <p className="text-sm font-semibold">Under {fmtValue("kcal", least)} calories a day is very low. Talk to a doctor before eating this little.</p>}
      <p className="text-sm text-muted">{why}</p>
      {(kcalOwn !== null || proteinOwn !== null) && (made.kcal !== undefined || made.protein !== undefined) && (
        <button
          type="button"
          className="min-h-11 text-sm underline"
          onClick={() => {
            setKcal(null);
            setProtein(null);
          }}
        >
          Use the worked-out values
        </button>
      )}
      {onNutrients && (
        <button type="button" className="card flex min-h-12 w-full items-center justify-between gap-3 p-4 text-left text-sm font-semibold" onClick={onNutrients}>
          Vitamins and minerals
          <Icon name="chevron" className="size-4 text-muted" />
        </button>
      )}
      {onSupplements && (
        <button type="button" className="card flex min-h-12 w-full items-center justify-between gap-3 p-4 text-left text-sm font-semibold" onClick={onSupplements}>
          Supplements
          <Icon name="chevron" className="size-4 text-muted" />
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </Screen>
  );
}
