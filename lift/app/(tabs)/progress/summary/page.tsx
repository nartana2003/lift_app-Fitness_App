"use client";

import { Suspense, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { PastSummaries } from "@/components/progress/PastSummaries";
import { SummaryView } from "@/components/progress/SummaryView";
import { allWorkouts } from "@/lib/history";
import { dayKey } from "@/lib/progress";
import { useSettings } from "@/lib/settings";
import { defaultPeriod, parsePeriod, type SummaryKind } from "@/lib/summary";
import { useToday } from "@/lib/useToday";

const urlOf = (view: SummaryKind, start?: Date) => `/progress/summary?view=${view}${start ? `&date=${dayKey(start)}` : ""}`;

/**
 * The summary, by week or month. The address holds what is shown (view=week|month, date, past=1).
 * Moving around uses the history API, which Next.js follows without asking the server, so it works offline.
 */
function SummaryInner() {
  const params = useSearchParams();
  const kind: SummaryKind = params.get("view") === "month" ? "month" : "week";
  const date = params.get("date");
  const { weekStart } = useSettings();
  const workouts = useLiveQuery(() => allWorkouts(), []);
  const today = useToday();
  // The time of the last change of workouts, day or period is close enough for "this point last week".
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => new Date(), [workouts, today, kind, date]);

  if (!workouts) return null;
  if (params.get("past")) {
    return (
      <PastSummaries
        workouts={workouts}
        weekStart={weekStart}
        kind={kind}
        onKind={(k) => window.history.replaceState(null, "", `${urlOf(k)}&past=1`)}
        onOpen={(start) => window.history.pushState(null, "", urlOf(kind, start))}
        onBack={() => window.history.replaceState(null, "", urlOf(kind))}
      />
    );
  }
  return (
    <SummaryView
      workouts={workouts}
      weekStart={weekStart}
      kind={kind}
      start={parsePeriod(kind, date, weekStart, now) ?? defaultPeriod(kind, workouts, weekStart, now)}
      now={now}
      onMove={(start) => window.history.replaceState(null, "", urlOf(kind, start))}
      onKind={(k) => window.history.replaceState(null, "", urlOf(k))}
      onPast={() => window.history.pushState(null, "", `${urlOf(kind)}&past=1`)}
    />
  );
}

export default function SummaryPage() {
  return (
    <Suspense>
      <SummaryInner />
    </Suspense>
  );
}
