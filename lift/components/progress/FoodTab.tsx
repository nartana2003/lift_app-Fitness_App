"use client";

// Progress > Food: calories and protein over the last 7 finished days, then the 7-day average of
// each tracked vitamin and mineral, the lowest first. Tap one for its days and sources.
import { useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { Screen } from "@/components/food/parts";
import { TrackNutrients } from "@/components/food/TrackNutrients";
import { GoalScreen, useBody } from "@/components/food/GoalScreen";
import { fmtValue, lastDays, NUTRIENT_LABEL, unitOf } from "@/lib/food/day";
import { dailyGoals } from "@/lib/food/goals";
import { foodSettings, foodSettingsLoaded, mealsBetween, supplementsOn } from "@/lib/food/log";
import { dailyTargets } from "@/lib/food/targets";
import { dailyAverage, HIGH_IN, intakeByDay, LOW, nearGoal, nutrientAverages, NEAR, topSources, type DayIntake, type NutrientAverage } from "@/lib/food/trends";
import { VITAMINS_AND_MINERALS, type VitaminOrMineral } from "@/lib/food/types";
import { useGoals } from "@/lib/goals";
import { useToday } from "@/lib/useToday";
import { Segmented } from "./Segmented";

const DAYS = 7;

const letter = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "narrow" });
};

const unlistedText = (n: NutrientAverage) => `${n.unlisted} ${n.unlisted === 1 ? "food" : "foods"} did not list ${n.key === "b12" ? "vitamin B12" : NUTRIENT_LABEL[n.key].toLowerCase()}`;

/** One bar a day, with the goal or target as a dashed line. `dark` bars are the ones near it. */
function DayBars({ days, values, line, dark, label }: { days: readonly string[]; values: readonly number[]; line?: number; dark: (value: number) => boolean; label: string }) {
  const top = Math.max(...values, line ?? 0, 1);
  return (
    <div role="img" aria-label={label} className="relative mt-3">
      <div className="relative flex h-28 items-end gap-2">
        {values.map((v, i) => (
          <div key={days[i]} className="flex h-full flex-1 items-end">
            <div className={`w-full rounded-t-md ${dark(v) ? "bg-accent" : "bg-border"}`} style={{ height: `${Math.max((v / top) * 100, v > 0 ? 3 : 0)}%` }} />
          </div>
        ))}
        {line !== undefined && <div aria-hidden className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted" style={{ bottom: `${(line / top) * 100}%` }} />}
      </div>
      <div className="mt-1 flex gap-2">
        {days.map((d) => (
          <span key={d} className="flex-1 text-center text-xs text-muted">
            {letter(d)}
          </span>
        ))}
      </div>
    </div>
  );
}

export function FoodTab() {
  const today = useToday();
  const data = useLiveQuery(async () => {
    const all = lastDays(today, DAYS + 1);
    const recent = await mealsBetween(all[0], today);
    const past = recent.filter((m) => m.date !== today);
    // Today is not over, so it would pull every average down. It counts only while it is all there is.
    return {
      days: past.length ? all.slice(0, DAYS) : all.slice(1),
      meals: past.length ? past : recent,
      settings: await foodSettings(),
      loaded: await foodSettingsLoaded(),
    };
  }, [today]);
  const body = useBody(!!data?.loaded);
  const { goalType } = useGoals();
  const [metric, setMetric] = useState<"kcal" | "protein">("kcal");
  const [open, setOpen] = useState<VitaminOrMineral | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [setup, setSetup] = useState(false);

  if (!data) return null;
  const { days, meals, settings } = data;
  const targets = dailyTargets(body.profile.gender, body.profile.birth_date, today);
  const goals = dailyGoals(settings, body.body, goalType, today);
  const intake = intakeByDay(days, meals, (d) => supplementsOn(settings, d));
  const logged = intake.filter((d) => d.foods > 0).length;
  const tracked = VITAMINS_AND_MINERALS.filter((k) => settings.tracked.includes(k));
  const goal = goals[metric];
  const average = dailyAverage(intake, metric);
  const near = goal ? nearGoal(intake, metric, goal) : undefined;
  const values = intake.map((d) => Math.round(d.totals.total[metric] ?? 0));
  const averages = targets ? nutrientAverages(intake, meals, tracked, targets) : [];
  const low = averages.filter((n) => n.fraction < LOW && !n.unsure);
  const unsure = averages.filter((n) => n.unsure);
  const rest = averages.filter((n) => n.fraction >= LOW);
  const unit = metric === "kcal" ? "kcal" : "g";
  const todayText = days.includes(today) ? "" : " Today counts once it is over.";
  const nearText = metric === "kcal" ? `within ${NEAR * 100}% of your goal` : "at or near your goal";

  if (logged === 0)
    return (
      <div className="card p-4">
        <h3 className="font-bold">No food logged in the last 7 days</h3>
        <p className="mt-1 text-sm text-muted">Log meals on the Food tab and your calories, protein, vitamins and minerals show here.</p>
      </div>
    );

  const row = (n: NutrientAverage) => (
    <li key={n.key}>
      <button type="button" className="block min-h-11 w-full py-3 text-left text-sm" aria-label={`${NUTRIENT_LABEL[n.key]}, details`} onClick={() => setOpen(n.key)}>
        <span className="flex items-center justify-between gap-3">
          <span className="font-semibold">{NUTRIENT_LABEL[n.key]}</span>
          <span className="whitespace-nowrap">
            {n.unsure && <span className="text-muted">at least </span>}
            <b>{fmtValue(n.key, n.average)}</b>
            <span className="text-muted">
              {" "}
              / {n.target.toLocaleString("en-US")} {unitOf(n.key)}
            </span>
          </span>
        </span>
        {n.unsure && <span className="block text-xs text-muted">{unlistedText(n)}</span>}
        <span aria-hidden className="mt-2 block h-1.5 overflow-hidden rounded-full bg-surface-2">
          <span className="block h-full rounded-full bg-muted" style={{ width: `${Math.min(n.fraction, 1) * 100}%` }} />
        </span>
      </button>
    </li>
  );

  return (
    <div className="space-y-3">
      <section className="card p-3">
        <Segmented
          options={[
            { value: "kcal", label: "Calories" },
            { value: "protein", label: "Protein" },
          ]}
          value={metric}
          onChange={setMetric}
        />
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3">
          <p>
            <b className="text-2xl">{average === undefined ? "Not listed" : Math.round(average).toLocaleString("en-US")}</b>
            <span className="text-muted"> {unit} a day</span>
          </p>
          {near && (
            <p className="text-sm font-semibold">
              {near.near} of {near.of} {near.of === 1 ? "day" : "days"} near goal
            </p>
          )}
        </div>
        <DayBars
          days={days}
          values={values}
          line={goal ?? undefined}
          dark={(v) => !!goal && (metric === "kcal" ? Math.abs(v - goal) <= goal * NEAR : v >= goal * (1 - NEAR))}
          label={`${metric === "kcal" ? "Calories" : "Protein"} a day for the last ${DAYS} days`}
        />
        {goal ? (
          <p className="mt-2 text-xs text-muted">
            Dashed line: your {metric === "kcal" ? "calorie" : "protein"} goal, {goal.toLocaleString("en-US")} {unit}. Dark bars are {nearText}. Days with no food logged are left out of the average.{todayText}
          </p>
        ) : (
          <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={() => setSetup(true)}>
            Set a goal to see how near you are
          </button>
        )}
      </section>

      <section className="card p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold">Vitamins and minerals</h3>
          <button type="button" className="min-h-11 px-1 text-sm font-semibold" onClick={() => setChoosing(true)}>
            Choose
          </button>
        </div>
        <p className="text-sm text-muted">Daily average, last 7 days. Tap one for detail.{!goal && todayText}</p>
        {!targets ? (
          <p className="mt-3 text-sm">
            <Link href="/profile" className="underline">
              Add your sex and birth date in Profile
            </Link>{" "}
            to see daily targets.
          </p>
        ) : tracked.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Nothing is switched on. Tap Choose to pick what to track.</p>
        ) : averages.length === 0 ? (
          <p className="mt-3 text-sm text-muted">None of the foods logged this week list a value for these.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {low.length > 0 && (
              <div>
                <div className="flex items-center justify-between pt-2 text-sm">
                  <h4 className="font-bold">Running low</h4>
                  <span className="text-xs text-muted">under {LOW * 100}% of target</span>
                </div>
                <ul className="divide-y divide-border">{low.map(row)}</ul>
              </div>
            )}
            {unsure.length > 0 && (
              <div>
                <h4 className="pt-2 text-sm font-bold">Not enough data</h4>
                <p className="text-xs text-muted">Some foods you logged do not list these, so you may be getting more.</p>
                <ul className="divide-y divide-border">{unsure.map(row)}</ul>
              </div>
            )}
            {rest.length > 0 && (
              <div>
                {low.length + unsure.length > 0 && <h4 className="pt-2 text-sm font-bold">On track</h4>}
                <ul className="divide-y divide-border">{rest.map(row)}</ul>
              </div>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-muted">Estimates from food, not a test for a deficiency.</p>
      </section>

      {open && targets && <NutrientSheet nutrient={open} days={intake} target={targets[open]} unsure={averages.find((n) => n.key === open && n.unsure)} meals={meals} onClose={() => setOpen(null)} />}
      {choosing && (data.loaded ? <TrackNutrients tracked={tracked} targets={targets} onBack={() => setChoosing(false)} /> : <Screen title="What to track" onBack={() => setChoosing(false)}><p className="text-sm text-muted">Loading your settings.</p></Screen>)}
      {setup && (data.loaded ? <GoalScreen setup={false} settings={settings} state={body} goalType={goalType} today={today} onClose={() => setSetup(false)} /> : <Screen title="Edit goal" onBack={() => setSetup(false)}><p className="text-sm text-muted">Loading your settings.</p></Screen>)}
    </div>
  );
}

/** One nutrient over the week: the average, each day against the target, and where it came from. */
function NutrientSheet({
  nutrient,
  days,
  target,
  unsure,
  meals,
  onClose,
}: {
  nutrient: VitaminOrMineral;
  days: readonly DayIntake[];
  target: number;
  /** Set when the average is low but foods with no value may explain it. */
  unsure?: NutrientAverage;
  meals: Parameters<typeof topSources>[0];
  onClose: () => void;
}) {
  const average = unsure?.average ?? dailyAverage(days, nutrient) ?? 0;
  const sources = topSources(meals, nutrient);
  const u = unitOf(nutrient);
  return (
    <div role="dialog" aria-modal="true" aria-label={NUTRIENT_LABEL[nutrient]} className="fixed inset-0 z-[50] flex items-end bg-black/40" onClick={onClose}>
      <div className="pb-safe mx-auto max-h-[85vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-t-2xl bg-bg px-4 pt-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-xl font-bold">{NUTRIENT_LABEL[nutrient]}</h3>
            <p className="text-sm text-muted">
              Last 7 days, daily target {target.toLocaleString("en-US")} {u}
            </p>
          </div>
          <button type="button" aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-2" onClick={onClose}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <p>
          {unsure && <span className="text-muted">at least </span>}
          <b className="text-2xl">
            {fmtValue(nutrient, average)} {u}
          </b>
          <span className="text-muted"> a day, {Math.round((average / target) * 100)}% of target</span>
        </p>
        {unsure && <p className="text-sm text-muted">{unlistedText(unsure)}, so you may be getting more.</p>}
        <DayBars
          days={days.map((d) => d.date)}
          values={days.map((d) => d.totals.total[nutrient] ?? 0)}
          line={target}
          dark={() => false}
          label={`${NUTRIENT_LABEL[nutrient]} a day for the last ${days.length} days`}
        />
        <div className="divide-y divide-border border-t border-border text-sm">
          {sources.length > 0 && (
            <div className="py-3">
              <p className="font-semibold">Most of yours came from</p>
              <p className="text-muted">{sources.join(", ")}</p>
            </div>
          )}
          <div className="py-3">
            <p className="font-semibold">Foods high in it</p>
            <p className="text-muted">{HIGH_IN[nutrient]}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
