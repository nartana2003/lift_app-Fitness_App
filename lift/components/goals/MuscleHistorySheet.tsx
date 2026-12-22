"use client";

import { useEffect, useMemo, useState } from "react";
import type { CreditMuscles } from "@/lib/muscleCredit";
import { fmtSets } from "@/lib/muscleCredit";
import { dayMonth, muscleHistory } from "@/lib/muscleHistory";
import { RANGES, type RangeKey, type WorkoutLite } from "@/lib/progress";

// Same ranges as the other Progress charts, without "All time".
const SHEET_RANGES = RANGES.filter((r) => r.weeks > 0);

// A short chart: no y axis, just the bars, a baseline and the goal line.
const W = 343;
const H = 110;
const PAD = { x: 4, t: 14, b: 18 };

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
  // The tapped bar; null is the current week.
  const [picked, setPicked] = useState<number | null>(null);
  const weeks = SHEET_RANGES.find((r) => r.key === range)?.weeks ?? 13;
  const h = useMemo(() => muscleHistory(workouts, muscle, target, weeks, weekStart, muscleOf, planned), [workouts, muscle, target, weeks, weekStart, muscleOf, planned]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const n = h.weeks.length;
  // Headroom above the tallest bar or the goal, so the goal label never sits on the top edge.
  const max = Math.max(1, target, ...h.weeks.map((w) => w.sets + w.planned)) * 1.15;
  const cw = W - 2 * PAD.x;
  const ch = H - PAD.t - PAD.b;
  const bw = cw / n;
  const barW = Math.min(bw * 0.6, 16);
  const y = (v: number) => PAD.t + ch - (v / max) * ch;
  const every = Math.ceil(n / 5);
  const shown = h.weeks[picked ?? n - 1];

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
              onClick={() => { setRange(r.key); setPicked(null); }}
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

        <p className="text-xs text-muted mb-1" aria-live="polite" data-testid="muscle-readout">
          {shown.range}: <span className="text-text font-semibold tabular-nums">{fmtSets(shown.sets)} sets</span>
          {shown.planned > 0 && ` + ${fmtSets(shown.planned)} planned`}
        </p>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={`${muscle} sets per week, goal ${fmtSets(target)}`}>
          <defs>
            <pattern id="mh-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="2" height="5" className="fill-muted" />
            </pattern>
          </defs>
          <line x1={PAD.x} x2={W - PAD.x} y1={y(0)} y2={y(0)} className="stroke-border" strokeWidth={1} />
          {h.weeks.map((w, i) => {
            const x = PAD.x + i * bw + (bw - barW) / 2;
            const label = `${w.range}: ${fmtSets(w.sets)} sets${w.planned > 0 ? `, ${fmtSets(w.planned)} planned` : ""}${w.current ? "" : w.met ? ", met" : ", missed"}`;
            const sel = (picked ?? n - 1) === i;
            // An empty week keeps a short faint stub so it still reads as a week.
            const bar = Math.max(2, y(0) - y(w.sets));
            return (
              <g key={w.start.getTime()} role="button" tabIndex={0} aria-label={label} aria-pressed={sel} className="cursor-pointer outline-none" onClick={() => setPicked(i)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setPicked(i)}>
                <title>{label}</title>
                <rect x={PAD.x + i * bw} y={PAD.t} width={bw} height={ch} fill="transparent" />
                {w.planned > 0 && <rect x={x} y={y(w.sets + w.planned)} width={barW} height={Math.max(0, y(w.sets) - y(w.sets + w.planned))} fill="url(#mh-hatch)" className="stroke-muted" strokeWidth={1} />}
                <rect x={x} y={y(0) - bar} width={barW} height={bar} rx={2} className={!w.current && w.met ? "fill-accent" : "fill-muted"} opacity={w.sets > 0 ? 1 : 0.35} />
                {sel && <rect x={x - 1.5} y={Math.min(y(0) - bar, y(w.sets + w.planned)) - 1.5} width={barW + 3} height={y(0) - Math.min(y(0) - bar, y(w.sets + w.planned)) + 3} rx={3} fill="none" className="stroke-text" strokeWidth={1} />}
                {(i % every === (n - 1) % every) && (
                  <text x={w.current ? x + barW : x + barW / 2} y={H - 4} fontSize={9.5} textAnchor={w.current ? "end" : "middle"} className={w.current ? "fill-text" : "fill-muted"} fontWeight={w.current ? 600 : 400}>
                    {w.current ? "This wk" : dayMonth(w.start)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={PAD.x} x2={W - PAD.x} y1={y(target)} y2={y(target)} className="stroke-text" strokeWidth={1.2} strokeDasharray="4 4" />
          <text x={W - PAD.x} y={y(target) - 4} fontSize={10} fontWeight={600} textAnchor="end" className="fill-text">Goal {fmtSets(target)}</text>
        </svg>
        <p className="text-xs text-muted mt-2">Black weeks hit the goal, grey missed, striped is planned.</p>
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
