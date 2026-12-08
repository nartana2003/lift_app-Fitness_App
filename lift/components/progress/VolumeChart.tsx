"use client";

import { useMemo, useState } from "react";
import { Area, AreaChart, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { RANGES, chartSummary, weeklyBuckets, weeksForRange, type Metric, type RangeKey, type WorkoutLite } from "@/lib/progress";
import { dispNum, type Unit } from "@/lib/units";
import { Segmented } from "./Segmented";

const INK = "#111111";

const kfmt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : String(Math.round(v)));
const minfmt = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h${Math.round(m % 60) ? ` ${Math.round(m % 60)}m` : ""}` : `${Math.round(m)}m`);

/** Weekly bars for Volume / Workouts / Duration with a range picker. */
export function VolumeChart({ workouts, unit, weekStart }: { workouts: WorkoutLite[]; unit: Unit; weekStart: 0 | 1 }) {
  const [metric, setMetric] = useState<Metric>("volume");
  const [range, setRange] = useState<RangeKey>("1m");
  // The tapped or clicked point; null is the last point (the current week).
  const [selected, setSelected] = useState<number | null>(null);
  // The point under the pointer, previewed in the readout until the pointer leaves.
  const [hover, setHover] = useState<number | null>(null);

  const data = useMemo(() => {
    const weeks = weeksForRange(range, workouts, weekStart);
    return weeklyBuckets(workouts, weeks, metric, weekStart).map((b) => ({
      label: b.label,
      value: metric === "volume" ? dispNum(b.value, unit) : Math.round(b.value),
    }));
  }, [workouts, metric, range, unit, weekStart]);

  const ticks = data.length ? [data[0].label, data[Math.floor(data.length / 2)].label, data[data.length - 1].label] : [];
  const fmt = (v: number) => (metric === "volume" ? `${kfmt(v)} ${unit}` : metric === "duration" ? minfmt(v) : String(v));
  const empty = data.every((d) => d.value === 0);
  const shown = chartSummary(data, hover ?? selected);
  const picked = chartSummary(data, selected);
  const metricLabel = metric === "volume" ? "Volume" : metric === "workouts" ? "Workouts" : "Duration";

  return (
    <section className="card p-3">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <Segmented
          value={metric}
          onChange={(m) => {
            setMetric(m);
            setSelected(null);
            setHover(null);
          }}
          options={[
            { value: "volume", label: "Volume" },
            { value: "workouts", label: "Workouts" },
            { value: "duration", label: "Duration" },
          ]}
        />
        <select className="field w-auto py-1.5 text-sm" value={range} onChange={(e) => {
            setRange(e.target.value as RangeKey);
            setSelected(null);
            setHover(null);
          }}
        >
          {RANGES.map((r) => (
            <option key={r.key} value={r.key}>{r.label}</option>
          ))}
        </select>
      </div>
      <div className="mb-2" aria-live="polite" data-testid="chart-readout">
        <p className="text-xs text-muted">{shown.label ?? metricLabel}</p>
        <p className="text-2xl font-bold tabular-nums">{fmt(shown.value)}</p>
      </div>
      <div className="h-52 relative">
        {empty && (
          <p className="absolute inset-0 grid place-items-center text-sm text-muted z-10 pointer-events-none">
            Finish a workout to see your trend
          </p>
        )}
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
            // Mousemove is not throttled so a click or tap (which follows its own
            // mousemove at once) reads the point under the pointer, not a stale one.
            throttledEvents={["touchmove", "pointermove", "scroll", "wheel"]}
            onMouseMove={(s) => setHover(s?.activeTooltipIndex == null ? null : Number(s.activeTooltipIndex))}
            onClick={(s) => {
              if (s?.activeTooltipIndex != null) setSelected(Number(s.activeTooltipIndex));
            }}
            onMouseLeave={() => setHover(null)}
          >
            <XAxis dataKey="label" ticks={ticks} interval={0} tick={{ fontSize: 10, fill: "#6b7280" }} tickLine={false} axisLine={{ stroke: "#e5e7eb" }} />
            <YAxis width={44} tick={{ fontSize: 10, fill: "#6b7280" }} tickLine={false} axisLine={false} tickFormatter={(v: number) => (metric === "volume" ? kfmt(v) : metric === "duration" ? minfmt(v) : String(v))} allowDecimals={false} />
            <Tooltip
              cursor={{ stroke: "#9ca3af" }}
              formatter={(v) => [fmt(Number(v)), metric === "volume" ? "Volume" : metric === "workouts" ? "Workouts" : "Duration"]}
              labelStyle={{ fontSize: 12 }}
              contentStyle={{ borderRadius: 12, border: "1px solid #e5e7eb", fontSize: 12 }}
            />
            <Area type="monotone" dataKey="value" stroke={INK} strokeWidth={2} fill="#e5e7eb" fillOpacity={0.6} dot={{ r: 2, fill: INK, strokeWidth: 0 }} activeDot={{ r: 4, fill: INK, strokeWidth: 0 }} />
            {!empty && picked.label !== null && (
              <ReferenceDot x={picked.label} y={picked.value} r={5} fill={INK} strokeWidth={0} />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
