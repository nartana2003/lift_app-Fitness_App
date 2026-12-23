"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/offline/db";
import { dayKey, type WorkoutLite } from "@/lib/progress";
import { defaultPeriod, periodLabel, type WeekStart } from "@/lib/summary";
import { useToday } from "@/lib/useToday";
import { Chevron } from "./SummaryParts";

/** Meta key (this device only): the first day of the week whose summary was opened last. */
const SEEN_KEY = "summary_seen";
export const markSeen = (week: Date) => db.meta.put({ key: SEEN_KEY, value: dayKey(week) });

/** The way into the summaries, at the top of Progress. Nothing before the first workout. */
export function SummaryCard({ workouts, weekStart }: { workouts: WorkoutLite[]; weekStart: WeekStart }) {
  const today = useToday();
  const seen = useLiveQuery(async () => ((await db.meta.get(SEEN_KEY))?.value as string | undefined) ?? null, []);
  const s = useMemo(() => {
    const now = new Date();
    return { week: defaultPeriod("week", workouts, weekStart, now), month: defaultPeriod("month", workouts, weekStart, now) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- today: the week changes at midnight
  }, [workouts, weekStart, today]);

  if (!workouts.length) return null;
  return (
    <section className="card divide-y divide-border px-4" aria-label="Summaries">
      <Link href="/progress/summary" className="flex min-h-11 items-center gap-2 py-3 text-sm">
        <span className="font-semibold">Weekly summary</span>
        {seen !== undefined && seen !== dayKey(s.week) && <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink">New</span>}
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{periodLabel("week", s.week)}</span>
        <Chevron className="size-[18px] text-muted" />
      </Link>
      <Link href="/progress/summary?view=month" className="flex min-h-11 items-center gap-2 py-3 text-sm">
        <span className="font-semibold">Monthly summary</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{periodLabel("month", s.month)}</span>
        <Chevron className="size-[18px] text-muted" />
      </Link>
    </section>
  );
}
