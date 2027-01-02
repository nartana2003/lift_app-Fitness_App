"use client";

// The calorie goal learned from the food log and the weigh-ins (lib/food/learn.ts): a
// suggestion on the Food screen, and how far along it is on Edit goal. A suggestion is
// never applied by itself, and the answer to one is kept on this device only.
import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { dayTotals, fmtValue, lastDays } from "@/lib/food/day";
import { dailyGoals } from "@/lib/food/goals";
import { answeredLately, FULL_DAYS, LEARN_DAYS, learnGoal, WEIGH_INS, type GoalAnswer, type Learned } from "@/lib/food/learn";
import { answerGoal, FOOD_GOAL_ANSWER_KEY, mealsBetween, supplementsOn, type FoodSettings } from "@/lib/food/log";
import type { GoalType } from "@/lib/goals";
import { measurementSeries } from "@/lib/measurements";
import { db } from "@/lib/offline/db";
import { useSettings } from "@/lib/settings";
import { toDisplay, type Unit } from "@/lib/units";
import type { BodyState } from "./GoalScreen";

export type GoalCheck = { learned: Learned; quiet: boolean; current: number | null; justUsed: boolean };

/** What the log says about the goal in use. Undefined while loading, and for someone it is not for. */
export function useGoalCheck(settings: FoodSettings, state: BodyState, goalType: GoalType, today: string): GoalCheck | undefined {
  const data = useLiveQuery(async () => {
    const days = lastDays(today, LEARN_DAYS + 1).slice(0, -1);
    return {
      days,
      meals: await mealsBetween(days[0], days[days.length - 1]),
      weights: await measurementSeries("body_weight"),
      answer: (await db.meta.get(FOOD_GOAL_ANSWER_KEY))?.value as GoalAnswer | undefined,
    };
  }, [today]);
  if (!data || !state.ready) return undefined;
  const days = data.days.map((date) => {
    const meals = data.meals.filter((m) => m.date === date);
    const totals = dayTotals(meals, supplementsOn(settings, date));
    return { date, kcal: meals.length && !totals.notListed.kcal ? totals.total.kcal : undefined };
  });
  const current = dailyGoals(settings, state.body, goalType, today).kcal;
  const learned = learnGoal({ days, weights: data.weights, body: state.body, goalType, current, today });
  const quiet = answeredLately(data.answer, today);
  return learned && { learned, quiet, current, justUsed: quiet && data.answer!.used !== null && data.answer!.used === current };
}

const kcalText = (n: number) => fmtValue("kcal", n);

/** "down 0.25 kg a week". */
export function weightText(perWeek: number, unit: Unit): string {
  const by = Math.round(Math.abs(toDisplay(perWeek, unit)) * 20) / 20;
  return by === 0 ? "steady" : `${perWeek < 0 ? "down" : "up"} ${by} ${unit} a week`;
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="py-2">
      {rows.map(([name, value]) => (
        <div key={name} className="flex justify-between gap-3 py-1 text-sm">
          <dt className="text-muted">{name}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const Caution = () => <p className="mt-2 text-xs text-muted">Only use this if you logged everything.</p>;

/** The suggestion under the day's calories: only while there is a new goal, and quiet for two weeks after an answer. */
export function GoalSuggestion({ check, own, today, onUse }: { check: GoalCheck | undefined; own: boolean; today: string; onUse: (kcal: number) => Promise<unknown> }) {
  const { unit } = useSettings();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!check || check.quiet || check.learned.status !== "ready") return null;
  const { burn, eaten, perWeek, goal } = check.learned;
  const up = check.current === null || goal > check.current;

  async function use() {
    setBusy(true);
    setFailed(false);
    try {
      await onUse(goal);
      await answerGoal({ date: today, used: goal });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-4" aria-label="Calorie goal suggestion">
      <h2 className="font-bold">{own || check.current === null ? "Time to update your calorie goal" : up ? "You burn more than we guessed" : "You burn less than we guessed"}</h2>
      <Rows
        rows={[
          ["You ate", `${kcalText(eaten)} a day`],
          ["Your weight", weightText(perWeek, unit)],
          ["So you burn about", `${kcalText(burn)} a day`],
        ]}
      />
      <div className="flex gap-2">
        <button type="button" className="btn-primary flex-1" disabled={busy} onClick={use}>
          Use {kcalText(goal)}
        </button>
        <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => void answerGoal({ date: today, used: null })}>
          Not now
        </button>
      </div>
      <Caution />
      {failed && (
        <p role="alert" className="mt-2 text-sm text-bad">
          Could not save the new goal. Try again.
        </p>
      )}
    </section>
  );
}

function Bar({ label, done, of }: { label: string; done: number; of: number }) {
  return (
    <div className="pt-3">
      <p className="flex justify-between gap-3 text-sm">
        <span className="font-semibold">{label}</span>
        <span className="text-muted">
          {Math.min(done, of)} of {of}
        </span>
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full bg-accent" style={{ width: `${Math.min(1, done / of) * 100}%` }} />
      </div>
    </div>
  );
}

const RIGHT: Record<GoalType, string> = {
  fat_loss: "This goal is right for losing fat.",
  build_muscle: "This goal is right for building muscle.",
  strength: "This goal is right for keeping your weight.",
  general: "This goal is right for keeping your weight.",
};

/** The same on Edit goal: what is still missing, the goal to use, or that the goal is right. `typed` is the goal in the box. */
export function GoalLearning({ check, typed, goalType, onUse }: { check: GoalCheck | undefined; typed: number | undefined; goalType: GoalType; onUse: (kcal: number) => void }) {
  const { unit } = useSettings();
  if (!check) return null;
  const { learned, current, justUsed } = check;
  const text = "mt-1 text-sm text-muted";
  let title = "Learning what you burn";
  let body: React.ReactNode;
  if (learned.status === "learning") {
    body = (
      <>
        <Bar label="Full days of food" done={learned.fullDays} of={FULL_DAYS} />
        <Bar label="Weigh-ins" done={learned.weighIns} of={WEIGH_INS} />
        <p className="mt-3 text-xs text-muted">{learned.weighIns >= WEIGH_INS && !learned.spread ? "Your weigh-ins are close together. Keep going until they cover three weeks." : "Counted over the last 4 weeks. Then Lift can suggest a goal that fits you."}</p>
      </>
    );
  } else if (learned.status === "unsure") {
    title = "Your log does not add up yet";
    body = <p className={text}>{learned.low ? "You ate less than your weight suggests, so some food may be missing. Log everything for a few more days." : "Your weight dropped faster than your food explains. Check your weigh-ins, or give it a few more days."}</p>;
  } else {
    title = `You burn about ${kcalText(learned.burn)} a day`;
    const unsaved = typed !== undefined && typed !== current;
    if (unsaved && typed === learned.goal) body = <p className={text}>Tap Save to use this goal.</p>;
    else if (justUsed && learned.status === "ready") body = <p className={text}>Goal updated. Lift checks again two weeks after you changed it.</p>;
    else if (learned.status === "right" && !unsaved) body = <p className={text}>{RIGHT[goalType]}</p>;
    else
      body = (
        <>
          <Rows
            rows={[
              ["You ate", `${kcalText(learned.eaten)} a day`],
              ["Your weight", weightText(learned.perWeek, unit)],
            ]}
          />
          <button type="button" className="btn-primary w-full" onClick={() => onUse(learned.goal)}>
            Use {kcalText(learned.goal)}
          </button>
          <Caution />
        </>
      );
  }
  return (
    <section className="card p-4" aria-label="What you burn">
      <h3 className="font-bold">{title}</h3>
      {body}
    </section>
  );
}
