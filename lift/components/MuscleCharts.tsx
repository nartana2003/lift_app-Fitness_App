"use client";

import { useId, useState } from "react";
import { MuscleIcon } from "@/components/MuscleIcon";
import { GROUP_MAP } from "@/lib/bodyMap";
import { fmtSets } from "@/lib/muscleCredit";
import type { MuscleGroup } from "@/lib/muscles";
import type { MuscleTotal } from "@/lib/muscleSplit";
import { fmtVolume, round1, toDisplay, type Unit } from "@/lib/units";

type Metric = "sets" | "volume";

const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-muted";
const kg = (v: number, unit: Unit) => (v > 0 ? fmtVolume(v, unit) : "Bodyweight");
const setsText = (n: number) => `${fmtSets(n)} set${n === 1 ? "" : "s"}`;

/**
 * Muscle split (one volume bar per muscle with the sets as text, primary then secondary) and Muscle overview
 * (a web chart of every muscle worked). Selecting a point or a name in the web
 * chart shows its details and highlights its bar row; selecting it again clears it.
 */
export function MuscleCharts({ totals, totalSets, totalVolume, unit }: { totals: MuscleTotal[]; totalSets: number; totalVolume: number; unit: Unit }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>("sets");
  const [info, setInfo] = useState(false);
  const [secOpen, setSecOpen] = useState(true);
  const secId = useId();
  if (totals.length === 0) return null;

  const toggle = (m: string) => setSelected((cur) => (cur === m ? null : m));
  const primary = totals.filter((t) => t.primary);
  const secondary = totals.filter((t) => !t.primary);
  const maxVol = Math.max(...totals.map((t) => t.volume), 1);
  const sel = totals.find((t) => t.muscle === selected);

  const row = (t: MuscleTotal) => (
    <li
      key={t.muscle}
      data-selected={t.muscle === selected || undefined}
      className={`grid grid-cols-[22px_minmax(0,1fr)_74px] items-center gap-3 rounded-xl border px-1.5 py-1.5 ${
        t.muscle === selected ? "border-accent bg-surface-2" : "border-transparent"
      }`}
    >
      {t.muscle in GROUP_MAP ? <MuscleIcon muscle={t.muscle as MuscleGroup} className="h-11 w-[22px]" /> : <span />}
      <div className="min-w-0">
        <p className="font-semibold text-[15px] leading-tight truncate">{t.muscle}</p>
        {t.volume > 0 ? (
          <div className={`mt-1.5 h-2 rounded-full ${t.muscle === selected ? "bg-border" : "bg-surface-2"}`} aria-hidden data-track>
            <Bar fraction={t.volume / maxVol} />
          </div>
        ) : (
          <p className="mt-0.5 text-xs text-muted">Bodyweight</p>
        )}
      </div>
      {t.volume > 0 ? (
        <div className="text-right leading-snug">
          <p className="text-[15px] font-bold">{kg(t.volume, unit)}</p>
          <p className="text-xs text-muted">{setsText(t.sets)}</p>
        </div>
      ) : (
        <p className="text-right text-[13px] font-semibold">{setsText(t.sets)}</p>
      )}
    </li>
  );

  return (
    <>
      <h2 className="text-lg font-semibold mt-8 mb-3">Muscle split</h2>
      <div className="card px-4 pb-1">
        <div className="flex gap-4 pt-3 pb-1 text-xs text-muted" aria-hidden>
          <span className="inline-flex items-center gap-1.5">
            <i className="block h-1.5 w-3.5 rounded-full bg-accent" />
            Volume
          </span>
        </div>
        {primary.length > 0 && (
          <>
            <p className="pt-2.5 pb-1">
              <span className={LABEL}>Primary muscles</span>
            </p>
            <ul aria-label="Primary muscles" className="-mx-1.5 pb-2">
              {primary.map(row)}
            </ul>
          </>
        )}
        {secondary.length > 0 && (
          <div className="border-t border-border">
            <button
              type="button"
              className="flex w-full items-center justify-between py-3 text-left"
              aria-expanded={secOpen}
              aria-controls={secOpen ? secId : undefined}
              onClick={() => setSecOpen(!secOpen)}
            >
              <span className={LABEL}>Secondary muscles</span>
              <svg
                viewBox="0 0 24 24"
                className={`size-5 shrink-0 text-muted transition-transform ${secOpen ? "rotate-180" : ""}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            {secOpen && (
              <ul id={secId} aria-label="Secondary muscles" className="-mx-1.5 pb-2">
                {secondary.map(row)}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between mt-8 mb-3">
        <h2 className="text-lg font-semibold">Muscle overview</h2>
        <button
          type="button"
          className="-my-2 -mr-2.5 grid size-11 place-items-center rounded-full text-muted"
          aria-label="About this chart"
          aria-expanded={info}
          onClick={() => setInfo(!info)}
        >
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 8h.01" />
          </svg>
        </button>
      </div>
      {info && (
        <p className="mb-2 rounded-xl bg-surface-2 px-3 py-2.5 text-[13px] text-muted">
          Each point is how much work that muscle got in this workout. Tap a point or a name to see details, and switch between sets and volume below.
        </p>
      )}
      <div className="card px-3 pt-3.5 pb-4">
        <Radar totals={totals} metric={metric} unit={unit} selected={selected} onSelect={toggle} />
        <div className="grid grid-cols-2 gap-2 mt-2" role="group" aria-label="Chart measure">
          {(
            [
              ["sets", "Total sets", fmtSets(totalSets)],
              ["volume", "Total volume", kg(totalVolume, unit)],
            ] as const
          ).map(([m, label, value]) => (
            <button
              key={m}
              type="button"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className={`grid min-h-16 justify-items-center gap-0.5 rounded-2xl bg-surface-2 p-2.5 ${
                metric === m ? "border-2 border-accent p-[9px]" : "border border-border"
              }`}
            >
              <span className="text-xs text-muted">{label}</span>
              <span className="text-lg font-bold">{value}</span>
            </button>
          ))}
        </div>
        <div aria-live="polite">
          {sel && (
            <div className="mt-3 rounded-2xl border border-border px-3.5 py-3">
              <h3 className="flex items-center gap-2 text-base font-bold">
                {sel.muscle}
                <span className="rounded-full border border-border px-2 text-[11px] font-semibold text-muted">{sel.primary ? "Primary" : "Secondary"}</span>
              </h3>
              <div className="mt-1.5 flex gap-5 text-sm">
                <p>
                  <b>{fmtSets(sel.sets)}</b> <span className="text-muted">{sel.sets === 1 ? "set" : "sets"}</span>
                </p>
                <p className="font-bold">{kg(sel.volume, unit)}</p>
              </div>
              <p className="mt-2 text-[13px] text-muted">
                Worked by <span className="font-medium text-text">{sel.exercises.join(", ")}</span>
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Bar({ fraction }: { fraction: number }) {
  // Any volume keeps a visible sliver (2%), even when it rounds to 0% of the largest.
  const pct = fraction > 0 ? Math.max(2, Math.round(Math.min(1, fraction) * 100)) : 0;
  return <i className="block h-2 rounded-full bg-accent" aria-hidden data-bar="Volume" style={{ width: `${pct}%` }} />;
}

// Web chart geometry, in viewBox units (360 x 340).
const CX = 180;
const CY = 170;
const R = 100;
const RINGS = 3;

function Radar({
  totals,
  metric,
  unit,
  selected,
  onSelect,
}: {
  totals: MuscleTotal[];
  metric: Metric;
  unit: Unit;
  selected: string | null;
  onSelect: (m: string) => void;
}) {
  const n = totals.length;
  const value = (t: MuscleTotal) => (metric === "sets" ? t.sets : t.volume);
  const max = Math.max(...totals.map(value)) || 1;
  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const at = (i: number, f: number) => [CX + R * f * Math.cos(angle(i)), CY + R * f * Math.sin(angle(i))] as const;
  const pts = (f: (i: number) => number) => totals.map((_, i) => at(i, f(i)).map((v) => v.toFixed(1)).join(",")).join(" ");
  const ringLabel = (v: number) => {
    if (metric === "sets") return fmtSets(v);
    const d = toDisplay(v, unit);
    return d >= 1000 ? `${round1(d / 1000)}k` : String(Math.round(d));
  };

  return (
    <svg viewBox="0 0 360 340" className="block h-auto w-full" role="group" aria-label="Muscle overview chart">
      {Array.from({ length: RINGS }, (_, k) => (k + 1) / RINGS).map((f) => (
        <g key={f}>
          {/* With fewer than three muscles a polygon has no area, so the rings are circles. */}
          {n >= 3 ? (
            <polygon points={pts(() => f)} className="fill-none stroke-border" />
          ) : (
            <circle cx={CX} cy={CY} r={R * f} className="fill-none stroke-border" />
          )}
          <text x={CX + 4} y={CY - R * f + 11} className="fill-muted text-[10px]">
            {ringLabel(max * f)}
          </text>
        </g>
      ))}
      {totals.map((t, i) => {
        const [x, y] = at(i, 1);
        return <line key={t.muscle} x1={CX} y1={CY} x2={x} y2={y} className="stroke-border" />;
      })}
      <polygon
        points={pts((i) => value(totals[i]) / max)}
        className="fill-text stroke-accent"
        fillOpacity={0.1}
        strokeWidth={2}
        strokeLinejoin="round"
        aria-hidden
      />
      {totals.map((t, i) => {
        const c = Math.cos(angle(i));
        const s = Math.sin(angle(i));
        return (
          <text
            key={t.muscle}
            x={CX + (R + 14) * c}
            y={CY + (R + 14) * s + (s > 0.5 ? 10 : s < -0.5 ? -2 : 4)}
            textAnchor={c > 0.3 ? "start" : c < -0.3 ? "end" : "middle"}
            className={`cursor-pointer fill-text text-[11px] ${t.muscle === selected ? "font-bold" : "font-medium"}`}
            onClick={() => onSelect(t.muscle)}
            aria-hidden
          >
            {/* Short name so long ones fit; the details card shows the full name. */}
            {t.muscle.split("/")[0]}
          </text>
        );
      })}
      {totals.map((t, i) => {
        const [x, y] = at(i, value(t) / max);
        const on = t.muscle === selected;
        return (
          <g
            key={t.muscle}
            role="button"
            tabIndex={0}
            aria-label={`${t.muscle}: ${metric === "sets" ? setsText(t.sets) : kg(t.volume, unit)}`}
            aria-pressed={on}
            className="group cursor-pointer outline-none"
            onClick={() => onSelect(t.muscle)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(t.muscle);
              }
            }}
          >
            {/* Invisible 48-unit hit area (about 44px at 390px wide); dashed ring when focused by keyboard. */}
            <circle cx={x} cy={y} r={24} className="fill-transparent stroke-transparent group-focus-visible:stroke-accent" strokeWidth={2} strokeDasharray="3 3" />
            {on && <circle cx={x} cy={y} r={12} className="fill-none stroke-accent" strokeWidth={2} data-ring />}
            <circle cx={x} cy={y} r={on ? 7 : 5.5} className="fill-accent stroke-bg" strokeWidth={2} />
          </g>
        );
      })}
    </svg>
  );
}
