"use client";

// What the food log says about a stalled lift (lib/food/stall.ts): the box on the Stalled lifts
// card, and the same message in words for the workout and the summaries.
import type { ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useBody } from "@/components/food/GoalScreen";
import { dayTotals, lastDays } from "@/lib/food/day";
import { dailyGoals } from "@/lib/food/goals";
import { FULL_DAYS, LEARN_DAYS } from "@/lib/food/learn";
import { foodSettings, foodSettingsLoaded, mealsBetween, supplementsOn } from "@/lib/food/log";
import { foodReason, lowAdvice, lowAmounts, lowText, lowTitle, type FoodReason } from "@/lib/food/stall";
import { useGoals } from "@/lib/goals";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import { useToday } from "@/lib/useToday";

/** Undefined while loading, null when food has nothing to say. */
export function useFoodReason(): FoodReason | null | undefined {
  const today = useToday();
  const data = useLiveQuery(async () => {
    const dates = lastDays(today, LEARN_DAYS + 1).slice(0, -1);
    return { dates, meals: await mealsBetween(dates[0], dates[dates.length - 1]), settings: await foodSettings(), loaded: await foodSettingsLoaded() };
  }, [today]);
  const body = useBody(!!data?.loaded);
  const { goalType } = useGoals();
  if (!data) return undefined;
  const { meals, settings } = data;
  // Someone who does not log food never waits for the profile.
  if (!meals.length) return null;
  if (!body.ready) return undefined;
  const days = data.dates.map((date) => {
    const of = meals.filter((m) => m.date === date);
    const { total, notListed } = dayTotals(of, supplementsOn(settings, date));
    const value = (key: "kcal" | "protein") => (of.length && !notListed[key] ? total[key] : undefined);
    return { date, kcal: value("kcal"), protein: value("protein") };
  });
  return foodReason({ days, goals: dailyGoals(settings, body.body, goalType, today), goalType });
}

/** On the Stalled lifts card. `first`: food is worth trying before the workout is changed. */
export function FoodReasonNote({ reason, first, className = "" }: { reason: FoodReason; first: boolean; className?: string }) {
  if (reason.status === "fine") return <p className={`text-sm ${className}`}>You are eating enough, so food is probably not why.</p>;
  if (reason.status === "few")
    return (
      <p className={`text-xs text-muted ${className}`}>
        {reason.logged} full {reason.logged === 1 ? "day" : "days"} of food logged in the last 4 weeks. Log {FULL_DAYS} and Lift can check if food is part of it.
      </p>
    );
  return (
    <div className={`rounded-lg bg-surface p-2.5 ${className}`}>
      <p className="text-sm font-semibold">{lowTitle(reason.low)}</p>
      {reason.low.map((l) => {
        const { average, goal } = lowAmounts(l);
        return (
          <div key={l.key} className="mt-2">
            <p className="flex justify-between gap-3 text-sm">
              <span>{l.key === "kcal" ? "Calories" : "Protein"} a day</span>
              <span className="text-muted">
                <b className="text-text">{average}</b> / {goal}
              </span>
            </p>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-muted" style={{ width: `${(l.average / l.goal) * 100}%` }} />
            </div>
          </div>
        );
      })}
      <p className="mt-1.5 text-xs text-muted">{reason.logged} full days logged in the last 4 weeks</p>
      <p className="mt-2 text-sm">{lowAdvice(reason.low, first)}</p>
    </div>
  );
}

/** The stall advice, or low food when that might be why. Nothing until the food is read, so one advice never turns into another. */
export function StallAdvice({ advice, children }: { advice: string; children: (text: string) => ReactNode }) {
  const reason = useFoodReason();
  if (reason === undefined) return null;
  // A lift getting harder needs the lighter week either way.
  return children(reason?.status === "low" && advice !== FATIGUE_ADVICE ? lowText(reason.low) : advice);
}
