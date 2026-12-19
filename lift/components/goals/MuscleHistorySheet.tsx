"use client";

import { useEffect, useMemo, useState } from "react";
import type { CreditMuscles } from "@/lib/muscleCredit";
import { fmtSets } from "@/lib/muscleCredit";
import { dayMonth, muscleHistory } from "@/lib/muscleHistory";
import { RANGES, type RangeKey, type WorkoutLite } from "@/lib/progress";

// Same ranges as the other Progress charts, without "All time".
const SHEET_RANGES = RANGES.filter((r) => r.weeks > 0);
const LIST_WEEKS = 5;

const W = 335;
const H = 168;
const PAD = { l: 24, r: 36, t: 12, b: 22 };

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
  const top = Math.max(target, ...h.weeks.map((w) => w.sets + w.planned));
  const step = top > 20 ? 10 : 5;
  const max = Math.max(step, Math.ceil(top / step) * step);
  const cw = W - PAD.l - PAD.r;
  const ch = H - PAD.t - PAD.b;
  const bw = cw / n;
  const barW = Math.min(bw * 0.62, 28);
  const y = (v: number) => PAD.t + ch - (v / max) * ch;
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const every = Math.ceil(n / 6);
  const shown = h.weeks[picked ?? n - 1];
  const list = h.weeks.filter((w) => !w.current).slice(-LIST_WEEKS).reverse();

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

        <select className="field w-auto py-1.5 text-sm mt-3" aria-label="Range" value={range} onChange={(e) => { setRange(e.target.value as RangeKey); setPicked(null); }}>
          {SHEET_RANGES.map((r) => (
            <option key={r.key} value={r.key}>{r.label}</option>
          ))}
        </select>

        <div className="grid grid-cols-3 gap-2 my-3">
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
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="stroke-border" strokeWidth={1} />
              <text x={PAD.l - 6} y={y(v) + 3.5} fontSize={10} textAnchor="end" className="fill-muted">{v}</text>
            </g>
          ))}
          {h.weeks.map((w, i) => {
            const x = PAD.l + i * bw + (bw - barW) / 2;
            const label = `${w.range}: ${fmtSets(w.sets)} sets${w.planned > 0 ? `, ${fmtSets(w.planned)} planned` : ""}${w.current ? "" : w.met ? ", met" : ", missed"}`;
            const sel = (picked ?? n - 1) === i;
            return (
              <g key={w.start.getTime()} role="button" tabIndex={0} aria-label={label} className="cursor-pointer outline-none" onClick={() => setPicked(i)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setPicked(i)}>
                <title>{label}</title>
                <rect x={PAD.l + i * bw} y={PAD.t} width={bw} height={ch} fill="transparent" />
                {w.planned > 0 && <rect x={x} y={y(w.sets + w.planned)} width={barW} height={Math.max(0, y(w.sets) - y(w.sets + w.planned))} fill="url(#mh-hatch)" className="stroke-muted" strokeWidth={1} />}
                <rect x={x} y={y(w.sets)} width={barW} height={Math.max(0, y(0) - y(w.sets))} rx={2} className={!w.current && w.met ? "fill-accent" : "fill-muted"} />
                {sel && <rect x={x - 1} y={y(w.sets + w.planned) - 1} width={barW + 2} height={y(0) - y(w.sets + w.planned) + 2} rx={3} fill="none" className="stroke-text" strokeWidth={1} />}
                {(i % every === (n - 1) % every) && (
                  <text x={x + barW / 2} y={H - 6} fontSize={9.5} textAnchor="middle" className={w.current ? "fill-text" : "fill-muted"} fontWeight={w.current ? 600 : 400}>
                    {w.current ? "This wk" : dayMonth(w.start)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={PAD.l} x2={W - PAD.r} y1={y(target)} y2={y(target)} className="stroke-text" strokeWidth={1.5} strokeDasharray="5 4" />
          <text x={W - PAD.r + 4} y={y(target) + 3.5} fontSize={10} fontWeight={600} className="fill-text">Goal {fmtSets(target)}</text>
        </svg>

        <p aria-label="Key" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted mt-2">
          <Swatch className="bg-accent" label="Met" />
          <Swatch className="bg-muted" label="Missed" />
          <Swatch className="bg-surface-2 border border-muted" label="Planned" hatch />
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block w-4 border-t-[1.5px] border-dashed border-text" />
            Goal
          </span>
        </p>

        {list.length > 0 && (
          <ul aria-label="Recent weeks" className="mt-3">
            {list.map((w) => (
              <li key={w.start.getTime()} className="flex items-center text-[13px] py-2 border-t border-border">
                <span className="flex-1">{w.range}</span>
                <span className="w-16 text-right tabular-nums">{fmtSets(w.sets)} sets</span>
                <span className={`w-20 text-right text-xs ${w.met ? "font-semibold" : "text-muted"}`}>{w.met ? "Met" : `${fmtSets(target - w.sets)} short`}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Stat({ value, extra, label }: { value: string; extra?: string; label: string }) {
  return (
    <div className="rounded-xl bg-surface-2 px-2.5 py-2">
      <b className="block text-lg font-bold tabular-nums">
        {value}
        {extra && <span className="text-[13px] font-medium text-muted"> {extra}</span>}
      </b>
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}

const HATCH = { backgroundImage: "repeating-linear-gradient(135deg, var(--muted) 0 2px, transparent 2px 5px)" };

function Swatch({ className, label, hatch }: { className: string; label: string; hatch?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={`inline-block size-3 rounded-[3px] ${className}`} style={hatch ? HATCH : undefined} />
      {label}
    </span>
  );
}
