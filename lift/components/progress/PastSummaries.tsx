"use client";

import { useMemo } from "react";
import type { WorkoutLite } from "@/lib/progress";
import { inPeriod, pastPeriods, periodLabel, periodWins, shiftPeriod, type SummaryKind, type WeekStart } from "@/lib/summary";
import { Segmented } from "./Segmented";
import { Chevron, count } from "./SummaryParts";

/** Every week or month with a workout, newest first. */
export function PastSummaries({
  workouts,
  weekStart,
  kind,
  onKind,
  onOpen,
  onBack,
}: {
  workouts: WorkoutLite[];
  weekStart: WeekStart;
  kind: SummaryKind;
  onKind: (k: SummaryKind) => void;
  onOpen: (start: Date) => void;
  onBack: () => void;
}) {
  const rows = useMemo(
    () =>
      pastPeriods(kind, workouts, weekStart).map((start) => {
        const end = shiftPeriod(kind, start, 1);
        const done = workouts.filter((w) => inPeriod(w, start, end)).length;
        const records = periodWins(workouts, start, end).filter((w) => w.record).length;
        return { start, text: count(done, "workout") + (records ? `, ${count(records, "record")}` : "") };
      }),
    [workouts, weekStart, kind],
  );
  return (
    <>
      <header className="mb-2 flex items-center gap-1 py-1.5">
        <button type="button" className="-ml-2.5 grid size-11 shrink-0 place-items-center text-muted" aria-label="Back" onClick={onBack}>
          <Chevron to="left" className="size-6" />
        </button>
        <h1 className="text-2xl font-bold tracking-tight">Past summaries</h1>
      </header>
      <Segmented
        value={kind}
        onChange={onKind}
        options={[
          { value: "week", label: "Weeks" },
          { value: "month", label: "Months" },
        ]}
      />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No workouts yet.</p>
      ) : (
        <ul className="card mt-3 divide-y divide-border px-4">
          {rows.map(({ start, text }) => (
            <li key={start.getTime()}>
              <button type="button" className="flex w-full items-center gap-3 py-3 text-left" onClick={() => onOpen(start)}>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{periodLabel(kind, start)}</span>
                  <span className="block text-xs text-muted">{text}</span>
                </span>
                <Chevron className="size-[18px] text-muted" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
