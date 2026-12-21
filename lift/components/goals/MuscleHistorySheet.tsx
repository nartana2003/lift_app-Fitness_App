"use client";

import { useEffect, useMemo, useState } from "react";
import type { CreditMuscles } from "@/lib/muscleCredit";
import { fmtSets } from "@/lib/muscleCredit";
import { muscleHistory, type MuscleWeek } from "@/lib/muscleHistory";
import { RANGES, type RangeKey, type WorkoutLite } from "@/lib/progress";

// Same ranges as the other Progress charts, without "All time".
const SHEET_RANGES = RANGES.filter((r) => r.weeks > 0);

/** Bottom sheet with one muscle's sets per week against its weekly goal, opened from the Weekly goals card. */
export function MuscleHistorySheet({ muscle, target, workouts, planned, weekStart, muscleOf, onClose }: {
  muscle: string;
  target: number;
  workouts: WorkoutLite[];
  /** Sets still planned this week for this muscle. */
  planned: number;
  weekStart: 0 | 1;
  muscleOf: (exerciseId: string) => CreditMuscles | undefined;
  onClose: () => void;
}) {
  const [range, setRange] = useState<RangeKey>("3m");
  const weeks = SHEET_RANGES.find((r) => r.key === range)?.weeks ?? 13;
  const h = useMemo(() => muscleHistory(workouts, muscle, target, weeks, weekStart, muscleOf, planned), [workouts, muscle, target, weeks, weekStart, muscleOf, planned]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`${muscle} history`} className="card w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-b-none sm:rounded-b-2xl p-4 pb-safe" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-lg font-bold leading-tight">{muscle}</h2>
            <p className="text-xs text-muted">Sets per week · goal {fmtSets(target)}</p>
          </div>
          <button className="size-9 rounded-full bg-surface-2 grid place-items-center" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div role="group" aria-label="Range" className="flex rounded-[10px] bg-surface-2 p-0.5 mt-3">
          {SHEET_RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              aria-label={r.label}
              aria-pressed={range === r.key}
              onClick={() => setRange(r.key)}
              className={`flex-1 rounded-lg py-1.5 text-xs ${range === r.key ? "bg-surface text-text font-semibold shadow-sm" : "text-muted"}`}
            >
              {r.key.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="flex gap-4 my-3">
          <Stat value={h.past ? `${h.hit} of ${h.past}` : "-"} label="weeks hit" />
          <Stat value={h.past ? fmtSets(Math.round(h.avg * 10) / 10) : "-"} label="avg sets" />
          <Stat value={fmtSets(h.thisWeek)} extra={h.thisWeekPlanned > 0 ? `+${fmtSets(h.thisWeekPlanned)}` : undefined} label="this week" />
        </div>

        <ul aria-label="Weeks">
          {h.weeks.slice().reverse().map((w) => (
            <WeekRow key={w.start.getTime()} week={w} target={target} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function Stat({ value, extra, label }: { value: string; extra?: string; label: string }) {
  return (
    <div>
      <b className="block text-base font-bold tabular-nums">
        {value}
        {extra && <span className="text-xs font-medium text-muted"> {extra}</span>}
      </b>
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}

const HATCH = { backgroundImage: "repeating-linear-gradient(135deg, var(--muted) 0 2px, transparent 2px 5px)" };

/** One week as a compact bar row, like the rows on the Weekly goals card. */
function WeekRow({ week: w, target }: { week: MuscleWeek; target: number }) {
  const goal = Math.max(1, target);
  const pct = Math.min(100, (w.sets / goal) * 100);
  // Only the part of the planned sets that fits under the goal is drawn.
  const ahead = Math.min(w.planned, Math.max(0, goal - w.sets));
  const label = `${w.range}: ${fmtSets(w.sets)} sets${w.planned > 0 ? `, ${fmtSets(w.planned)} planned` : ""}${w.current ? "" : w.met ? ", met" : ", missed"}`;
  return (
    <li aria-label={label} title={label} className="flex h-7 items-center gap-2 text-[13px]">
      <span className={`w-28 shrink-0 truncate ${w.current ? "font-semibold" : ""}`}>{w.current ? "This week" : w.range}</span>
      <span className="relative flex-1 h-2 rounded-full bg-surface-2 overflow-hidden">
        {ahead > 0 && <span className="absolute inset-y-0" style={{ left: `${pct}%`, width: `${(ahead / goal) * 100}%`, ...HATCH }} />}
        <span className={`absolute inset-y-0 left-0 rounded-full ${!w.current && w.met ? "bg-accent" : "bg-muted"}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="w-12 text-right text-xs text-muted tabular-nums">
        {fmtSets(w.sets)}/{fmtSets(target)}
      </span>
    </li>
  );
}
