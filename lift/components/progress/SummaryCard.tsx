"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/offline/db";
import { dayKey, type WorkoutLite } from "@/lib/progress";
import { defaultPeriod, periodLabel, type SummaryKind, type WeekStart } from "@/lib/summary";
import { useToday } from "@/lib/useToday";
import { Chevron } from "./SummaryParts";

/** Meta key (this device only): the first day of the week whose summary was opened last. */
const SEEN_KEY = "summary_seen";
export const markSeen = (week: Date) => db.meta.put({ key: SEEN_KEY, value: dayKey(week) });

/** Which of week or month was opened last, kept on this device only (a display choice, not synced). */
const KIND_KEY = "lift.summaryKind";
export const rememberKind = (kind: SummaryKind) => localStorage.setItem(KIND_KEY, kind);

/** The way into the summaries, at the top of Progress: one strip for the newest week, or the month if that was opened last. Nothing before the first workout. */
export function SummaryCard({ workouts, weekStart }: { workouts: WorkoutLite[]; weekStart: WeekStart }) {
  const today = useToday();
  const seen = useLiveQuery(async () => ((await db.meta.get(SEEN_KEY))?.value as string | undefined) ?? null, []);
  const [kind, setKind] = useState<SummaryKind>("week");
  useEffect(() => setKind(localStorage.getItem(KIND_KEY) === "month" ? "month" : "week"), []);
  const s = useMemo(() => {
    const now = new Date();
    return { week: defaultPeriod("week", workouts, weekStart, now), month: defaultPeriod("month", workouts, weekStart, now) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- today: the week changes at midnight
  }, [workouts, weekStart, today]);

  if (!workouts.length) return null;
  return (
    <section className="card px-4" aria-label="Summary">
      <Link href={`/progress/summary?view=${kind}`} className="flex min-h-11 items-center gap-2 py-3 text-sm">
        <span className="font-semibold">Summary</span>
        {kind === "week" && seen !== undefined && seen !== dayKey(s.week) && <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink">New</span>}
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{periodLabel(kind, s[kind])}</span>
        <Chevron className="size-[18px] text-muted" />
      </Link>
    </section>
  );
}
