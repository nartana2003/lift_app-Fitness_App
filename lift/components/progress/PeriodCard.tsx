"use client";

import { useMemo } from "react";
import { BodyMap } from "@/components/MuscleIcon";
import { monthSetsPerWeek } from "@/lib/bodyMap";
import { useCatalogue } from "@/lib/catalogue";
import { isoWeek, periodStats, type WorkoutLite } from "@/lib/progress";
import { addDays, addMonths, compare, formatDuration, startOfMonth, startOfWeek, type Delta } from "@/lib/stats";
import { fmtVolume, type Unit } from "@/lib/units";
import { Segmented } from "./Segmented";

/** Change against the previous period as a number (like the home page), not a percentage. */
function DeltaTag({ d, fmt }: { d: Delta; fmt: (n: number) => string }) {
  if (d.diff === 0) return <span className="text-[11px] text-muted">same as last</span>;
  const up = d.diff > 0;
  return (
    <span className={`text-[11px] font-semibold ${up ? "text-text" : "text-muted"}`}>
      {up ? "▲" : "▼"} {fmt(Math.abs(d.diff))}
    </span>
  );
}

/** "This week" / "This month": body map and comparison with the previous period (the muscle list is the goals card). */
type Mode = "week" | "month";

export function PeriodCard({ workouts, unit, weekStart, mode, onModeChange }: { workouts: WorkoutLite[]; unit: Unit; weekStart: 0 | 1; mode: Mode; onModeChange: (m: Mode) => void }) {
  const { get } = useCatalogue();

  const { cur, prev, title, sub, perWeek } = useMemo(() => {
    const now = new Date();
    // Primary muscles get a full set, secondary ones half (lib/muscleCredit.ts).
    const muscleOf = (id: string) => get(id);
    if (mode === "week") {
      const from = startOfWeek(now, weekStart);
      const prevFrom = addDays(from, -7);
      return {
        cur: periodStats(workouts, from, addDays(from, 7), muscleOf),
        prev: periodStats(workouts, prevFrom, from, muscleOf),
        title: "This week",
        sub: `Week ${isoWeek(from)}`,
        perWeek: null,
      };
    }
    const from = startOfMonth(now);
    const prevFrom = addMonths(from, -1);
    return {
      cur: periodStats(workouts, from, addMonths(from, 1), muscleOf),
      prev: periodStats(workouts, prevFrom, from, muscleOf),
      title: "This month",
      sub: from.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
      perWeek: true,
    };
  }, [workouts, mode, weekStart, get]);

  const cmp = compare(cur, prev);

  return (
    <section className="card p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
          <p className="text-lg font-semibold text-muted">{sub}</p>
        </div>
        <Segmented
          value={mode}
          onChange={onModeChange}
          options={[
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
      </div>

      <div className="my-4">
        <BodyMap setsByGroup={perWeek ? monthSetsPerWeek(cur.sets_by_muscle, startOfMonth(new Date()), new Date()) : cur.sets_by_muscle} />
        <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-muted">
          Less
          {["#9ca3af", "#6b7280", "#374151", "#111111"].map((c) => (
            <span key={c} className="size-3 rounded-sm" style={{ background: c }} />
          ))}
          More
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center border-y border-border py-3">
        <div>
          <p className="text-xl font-bold">{cmp.sessions.current}</p>
          <p className="text-xs text-muted">workouts</p>
          <DeltaTag d={cmp.sessions} fmt={String} />
        </div>
        <div>
          <p className="text-xl font-bold">{formatDuration(cmp.duration.current)}</p>
          <p className="text-xs text-muted">time</p>
          <DeltaTag d={cmp.duration} fmt={formatDuration} />
        </div>
        <div>
          <p className="text-xl font-bold">{fmtVolume(cmp.volume.current, unit)}</p>
          <p className="text-xs text-muted">volume</p>
          <DeltaTag d={cmp.volume} fmt={(n) => fmtVolume(n, unit)} />
        </div>
      </div>
      <p className="text-[11px] text-muted mt-1.5 text-center">vs last {mode}</p>
    </section>
  );
}
