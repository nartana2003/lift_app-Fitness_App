"use client";

// Progress > Food: calories and protein a day, a week at a time, then the 7-day average of fibre,
// sugar and sodium and of each tracked vitamin and mineral. Tap one for its days and sources.
import { useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { Screen } from "@/components/food/parts";
import { TrackNutrients } from "@/components/food/TrackNutrients";
import { GoalScreen, useBody } from "@/components/food/GoalScreen";
import { fmtNutrient, fmtValue, lastDays, NUTRIENT_LABEL, unitOf } from "@/lib/food/day";
import { dailyGoals, otherTargets } from "@/lib/food/goals";
import { foodSettings, foodSettingsLoaded, mealsBetween, supplementsOn } from "@/lib/food/log";
import { dailyTargets } from "@/lib/food/targets";
import { countedDays, dailyAverage, HIGH_IN, intakeByDay, isLimit, isNear, LOW, macroShares, nearGoal, nutrientAverage, nutrientAverages, topSources, type DayIntake, type DetailNutrient, type NutrientAverage } from "@/lib/food/trends";
import { VITAMINS_AND_MINERALS } from "@/lib/food/types";
import { useGoals } from "@/lib/goals";
import { useToday } from "@/lib/useToday";
import { ChartKey, dayName, FoodChart, shortDate } from "./FoodChart";
import { Segmented } from "./Segmented";

const DAYS = 7;
/** How many weeks the arrows go through, this one included. One more is loaded to compare the oldest with. */
const WEEKS = 4;

const MACROS = [
  { key: "protein", bar: "bg-accent" },
  { key: "carbs", bar: "bg-muted" },
  { key: "fat", bar: "bg-faint" },
] as const;

const FOOD_FACTS = ["fibre", "sugar", "sodium"] as const;

const unlistedText = (n: NutrientAverage) => `${n.unlisted} ${n.unlisted === 1 ? "food" : "foods"} did not list ${n.key === "b12" ? "vitamin B12" : NUTRIENT_LABEL[n.key].toLowerCase()}`;

export function FoodTab() {
  const today = useToday();
  const data = useLiveQuery(async () => {
    const all = lastDays(today, DAYS * (WEEKS + 1));
    return { all, meals: await mealsBetween(all[0], today), settings: await foodSettings(), loaded: await foodSettingsLoaded() };
  }, [today]);
  const body = useBody(!!data?.loaded);
  const { goalType } = useGoals();
  const [metric, setMetric] = useState<"kcal" | "protein">("kcal");
  const [weeksAgo, setWeeksAgo] = useState(0);
  // The tapped day; null shows the average.
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<DetailNutrient | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [setup, setSetup] = useState(false);

  if (!data) return null;
  const { all, settings } = data;
  const targets = dailyTargets(body.profile.gender, body.profile.birth_date, today);
  const goals = dailyGoals(settings, body.body, goalType, today);
  const others = otherTargets(goals, body.profile.gender);
  const intake = intakeByDay(all, data.meals, (d) => supplementsOn(settings, d));
  const weekOf = (ago: number) => intake.slice(DAYS * (WEEKS - ago), DAYS * (WEEKS - ago + 1));

  // The lists are always the last 7 days; the arrows only move the chart.
  const recent = weekOf(0);
  const recentCounted = countedDays(recent, today);
  const meals = data.meals.filter((m) => recentCounted.some((d) => d.date === m.date));
  const tracked = VITAMINS_AND_MINERALS.filter((k) => settings.tracked.includes(k));
  const averages = targets ? nutrientAverages(recentCounted, meals, tracked, targets) : [];
  const low = averages.filter((n) => n.fraction < LOW && !n.unsure);
  const unsure = averages.filter((n) => n.unsure);
  const rest = averages.filter((n) => n.fraction >= LOW);
  const facts = FOOD_FACTS.flatMap((k) => nutrientAverage(recentCounted, meals, k, others[k]) ?? []);

  const week = weekOf(weeksAgo);
  const counted = countedDays(week, today);
  const day = week.find((d) => d.date === picked);
  const goal = goals[metric];
  const unit = metric === "kcal" ? "kcal" : "g";
  const amount = (n: number) => `${Math.round(n).toLocaleString("en-US")} ${unit}`;
  const average = dailyAverage(counted, metric);
  const value = day ? day.totals.total[metric] : average;
  const near = goal ? nearGoal(counted, metric, goal) : undefined;
  const before = dailyAverage(weekOf(weeksAgo + 1), metric);
  // A week with only today in it is not over, so it is not compared.
  const change = counted !== week && average !== undefined && before !== undefined ? Math.round(average) - Math.round(before) : undefined;
  const todayWaits = counted !== week && week.some((d) => d.date === today && d.foods > 0);
  const hasOlder = weeksAgo < WEEKS - 1 && intake.slice(0, DAYS * (WEEKS - weeksAgo)).some((d) => d.foods > 0);

  const move = (by: number) => {
    setWeeksAgo(weeksAgo + by);
    setPicked(null);
  };

  if (recent.every((d) => d.foods === 0))
    return (
      <div className="card p-4">
        <h3 className="font-bold">No food logged in the last 7 days</h3>
        <p className="mt-1 text-sm text-muted">Log meals on the Food tab and your calories, protein, vitamins and minerals show here.</p>
      </div>
    );

  const shown = [...facts, ...averages].find((n) => n.key === open);

  const row = (n: NutrientAverage) => (
    <li key={n.key}>
      <button type="button" className="block min-h-11 w-full py-3 text-left text-sm" aria-label={`${NUTRIENT_LABEL[n.key]}, details`} onClick={() => setOpen(n.key)}>
        <span className="flex items-center justify-between gap-3">
          <span className="font-semibold">{NUTRIENT_LABEL[n.key]}</span>
          <span className="whitespace-nowrap">
            {n.unsure && <span className="text-muted">at least </span>}
            <b>{fmtValue(n.key, n.average)}</b>
            <span className="text-muted">
              {n.target !== undefined && ` / ${n.target.toLocaleString("en-US")}`} {unitOf(n.key)}
              {isLimit(n.key) && " limit"}
            </span>
          </span>
        </span>
        {n.unsure && <span className="block text-xs text-muted">{unlistedText(n)}</span>}
        {n.target !== undefined && (
          <span aria-hidden className="mt-2 block h-1.5 overflow-hidden rounded-full bg-surface-2">
            <span className="block h-full rounded-full bg-muted" style={{ width: `${Math.min(n.fraction, 1) * 100}%` }} />
          </span>
        )}
      </button>
    </li>
  );

  return (
    <div className="space-y-3">
      <section className="card p-3">
        <div className="flex items-center justify-between">
          <Segmented
            options={[
              { value: "kcal", label: "Calories" },
              { value: "protein", label: "Protein" },
            ]}
            value={metric}
            onChange={setMetric}
          />
          <div className="flex">
            <WeekArrow label="Week before" path="M15 6l-6 6 6 6" disabled={!hasOlder} onClick={() => move(1)} />
            <WeekArrow label="Week after" path="M9 6l6 6-6 6" disabled={weeksAgo === 0} onClick={() => move(-1)} />
          </div>
        </div>
        <div className="mt-2" aria-live="polite">
          <p className="text-xs text-muted">{day ? dayName(day.date, today) : weeksAgo === 0 ? "Last 7 days" : `${shortDate(week[0].date)} to ${shortDate(week[DAYS - 1].date)}`}</p>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p>
              <b className="text-2xl">{value !== undefined ? Math.round(value).toLocaleString("en-US") : day || counted.some((d) => d.foods > 0) ? "Not listed" : "Nothing logged"}</b>
              {value !== undefined && (
                <span className="text-muted">
                  {" "}
                  {unit}
                  {!day && " a day"}
                </span>
              )}
            </p>
            {day && goal && value !== undefined ? (
              <p className="text-sm font-semibold">
                {day.date === today && value < goal ? `${amount(goal - value)} left` : isNear(metric, value, goal) ? "Near goal" : `${amount(Math.abs(goal - value))} ${value < goal ? "under" : "over"}`}
              </p>
            ) : (
              !day &&
              near &&
              near.of > 0 && (
                <p className="text-sm font-semibold">
                  {near.near} of {near.of} {near.of === 1 ? "day" : "days"} near goal
                </p>
              )
            )}
          </div>
          <p className="min-h-4 text-xs text-muted">
            {day
              ? "Tap the bar again for the average"
              : change !== undefined
                ? change === 0
                  ? "Same as the week before"
                  : `${change > 0 ? "Up" : "Down"} ${amount(Math.abs(change))} from the week before`
                : todayWaits && "Today counts once it is over."}
          </p>
        </div>
        <FoodChart
          days={week}
          today={today}
          nutrient={metric}
          line={goal ?? undefined}
          lineLabel="Goal"
          dark={(v) => !!goal && isNear(metric, v, goal)}
          split={metric === "kcal" ? MACROS : undefined}
          picked={picked}
          onPick={setPicked}
          label={`${metric === "kcal" ? "Calories" : "Protein"} a day`}
        />
        {metric === "kcal" ? (
          <>
            <dl className="mt-3 flex justify-between gap-2 text-xs">
              {MACROS.map(({ key, bar }) => (
                <div key={key}>
                  <dt className="flex items-center gap-1.5 text-muted">
                    <span aria-hidden className={`size-2.5 rounded-sm ${bar}`} />
                    {NUTRIENT_LABEL[key]}
                  </dt>
                  <dd className="pl-4 text-sm font-semibold">{fmtNutrient(key, day ? day.totals.total[key] : dailyAverage(counted, key))}</dd>
                </div>
              ))}
            </dl>
            {week.some((d) => (macroShares(d.totals.total)?.other ?? 0) > 0) && <p className="mt-2 text-xs text-muted">The palest part is calories from foods that do not list these, or from alcohol.</p>}
          </>
        ) : (
          <ChartKey near={goal ? "Near goal" : undefined} today={weeksAgo === 0} />
        )}
        {!goal && (
          <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={() => setSetup(true)}>
            Set a goal to see how near you are
          </button>
        )}
      </section>

      {facts.length > 0 && (
        <section className="card p-3">
          <h3 className="font-bold">Fibre, sugar and sodium</h3>
          <p className="text-sm text-muted">Daily average, last 7 days. Tap one for detail.</p>
          <ul className="divide-y divide-border">{facts.map(row)}</ul>
        </section>
      )}

      <section className="card p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold">Vitamins and minerals</h3>
          <button type="button" className="min-h-11 px-1 text-sm font-semibold" onClick={() => setChoosing(true)}>
            Choose
          </button>
        </div>
        <p className="text-sm text-muted">Daily average, last 7 days. Tap one for detail.</p>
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

      {shown && <NutrientSheet shown={shown} days={recent} today={today} meals={meals} onClose={() => setOpen(null)} />}
      {choosing && (data.loaded ? <TrackNutrients tracked={tracked} targets={targets} onBack={() => setChoosing(false)} /> : <Screen title="What to track" onBack={() => setChoosing(false)}><p className="text-sm text-muted">Loading your settings.</p></Screen>)}
      {setup && (data.loaded ? <GoalScreen setup={false} settings={settings} state={body} goalType={goalType} today={today} onClose={() => setSetup(false)} /> : <Screen title="Edit goal" onBack={() => setSetup(false)}><p className="text-sm text-muted">Loading your settings.</p></Screen>)}
    </div>
  );
}

function WeekArrow({ label, path, disabled, onClick }: { label: string; path: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} disabled={disabled} className="grid size-11 place-items-center rounded-full disabled:opacity-25" onClick={onClick}>
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={path} />
      </svg>
    </button>
  );
}

/** One nutrient over the week: the average, each day against the target, and where it came from. */
function NutrientSheet({
  shown,
  days,
  today,
  meals,
  onClose,
}: {
  shown: NutrientAverage;
  days: readonly DayIntake[];
  today: string;
  meals: Parameters<typeof topSources>[0];
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const { key: nutrient, target } = shown;
  const day = days.find((d) => d.date === picked);
  const value = day ? day.totals.total[nutrient] : shown.average;
  const sources = topSources(meals, nutrient);
  const limit = isLimit(nutrient);
  const share = target !== undefined && value !== undefined && `${Math.round((value / target) * 100)}% of ${limit ? "limit" : "target"}`;
  return (
    <div role="dialog" aria-modal="true" aria-label={NUTRIENT_LABEL[nutrient]} className="fixed inset-0 z-[50] flex items-end bg-black/40" onClick={onClose}>
      <div className="pb-safe mx-auto max-h-[85vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-t-2xl bg-bg px-4 pt-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-xl font-bold">{NUTRIENT_LABEL[nutrient]}</h3>
            <p className="text-sm text-muted">{day ? dayName(day.date, today) : "Last 7 days"}</p>
          </div>
          <button type="button" aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-2" onClick={onClose}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <p aria-live="polite">
          {!day && shown.unsure && <span className="text-muted">at least </span>}
          <b className="text-2xl">{fmtNutrient(nutrient, value)}</b>
          <span className="text-muted">
            {" "}
            {[!day && "a day", share].filter(Boolean).join(", ")}
          </span>
        </p>
        {shown.unsure && <p className="text-sm text-muted">{unlistedText(shown)}, so you may be getting more.</p>}
        {nutrient === "sugar" && <p className="text-sm text-muted">This counts all sugar, with what is in fruit and milk. The limit is the daily amount food labels in Australia and New Zealand use.</p>}
        <FoodChart
          days={days}
          today={today}
          nutrient={nutrient}
          line={target}
          lineLabel={limit ? "Limit" : "Target"}
          dark={(v) => target !== undefined && (limit ? v <= target : isNear(nutrient, v, target))}
          picked={picked}
          onPick={setPicked}
          label={`${NUTRIENT_LABEL[nutrient]} a day`}
        />
        <ChartKey near={target === undefined ? undefined : limit ? "Under limit" : "Near target"} today />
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
