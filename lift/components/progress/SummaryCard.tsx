"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
import { allTargets, useGoals } from "@/lib/goals";
import { db } from "@/lib/offline/db";
import { dayKey, type WorkoutLite } from "@/lib/progress";
import { defaultPeriod, inPeriod, periodLabel, periodWins, shiftPeriod, weekMuscles, type WeekStart } from "@/lib/summary";
import { useToday } from "@/lib/useToday";
import { Chevron, count } from "./SummaryParts";

/** Meta key (this device only): the first day of the week whose summary was opened last. */
const SEEN_KEY = "summary_seen";
export const markSeen = (week: Date) => db.meta.put({ key: SEEN_KEY, value: dayKey(week) });

/** The way into the summaries, at the top of Progress. Nothing before the first workout. */
export function SummaryCard({ workouts, weekStart }: { workouts: WorkoutLite[]; weekStart: WeekStart }) {
  const { get, loading } = useCatalogue();
  const goals = useGoals();
  const today = useToday();
  const seen = useLiveQuery(async () => ((await db.meta.get(SEEN_KEY))?.value as string | undefined) ?? null, []);
  const s = useMemo(() => {
    const now = new Date();
    const week = defaultPeriod("week", workouts, weekStart, now);
    const end = shiftPeriod("week", week, 1);
    const { hit, missed } = weekMuscles(workouts, week, weekStart, get, allTargets(goals));
    return {
      week,
      month: defaultPeriod("month", workouts, weekStart, now),
      done: workouts.filter((w) => inPeriod(w, week, end)).length,
      records: periodWins(workouts, week, end).filter((w) => w.record).length,
      hit: hit.length,
      muscles: hit.length + missed.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- today: the week changes at midnight
  }, [workouts, weekStart, get, goals, today]);

  if (!workouts.length) return null;
  return (
    <section className="card divide-y divide-border px-4" aria-label="Summaries">
      <Link href="/progress/summary" className="block py-4">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="text-lg font-bold">Weekly summary</span>
              {seen !== undefined && seen !== dayKey(s.week) && <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink">New</span>}
            </span>
            <span className="block text-xs text-muted">{periodLabel("week", s.week)}</span>
          </span>
          <Chevron className="size-[18px] text-muted" />
        </span>
        <span className="mt-2 block text-sm">
          {count(s.done, "workout")}
          {s.records > 0 && `, ${count(s.records, "record")}`}.{!loading && s.done > 0 && ` ${s.hit} of ${s.muscles} muscles on target.`}
        </span>
      </Link>
      <Link href="/progress/summary?view=month" className="flex min-h-11 items-center gap-2 py-3 text-sm">
        <span className="font-semibold">Monthly summary</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{periodLabel("month", s.month)}</span>
        <Chevron className="size-[18px] text-muted" />
      </Link>
    </section>
  );
}
