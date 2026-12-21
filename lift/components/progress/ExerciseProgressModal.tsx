"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ExerciseDemo } from "@/components/ExerciseDemo";
import { isCardio } from "@/lib/cardio";
import { useCatalogue } from "@/lib/catalogue";
import { exerciseSessions } from "@/lib/history";
import { cardioSeries, exerciseSeries, filterByRange, fmtCardioChange, fmtCardioValue, isBodyweightHistory, RANGES, type CardioMetric, type ExerciseMetric, type RangeKey } from "@/lib/progress";
import { useSettings } from "@/lib/settings";
import { dispNum } from "@/lib/units";
import { Segmented } from "./Segmented";

const METRICS: { value: ExerciseMetric; label: string }[] = [
  { value: "e1rm", label: "Est. Strength" },
  { value: "weight", label: "Weight" },
  { value: "volume", label: "Volume" },
];

// Pace stays in lib/progress but is not offered on the sheet.
const CARDIO_METRICS: { value: CardioMetric; label: string }[] = [
  { value: "distance", label: "Distance" },
  { value: "time", label: "Time" },
];

/** Progress sheet for one exercise, opened from Progress > Exercises and from the exercise page. */
export function ExerciseProgressModal({ exerciseId, onClose }: { exerciseId: string; onClose: () => void }) {
  const { get } = useCatalogue();
  const { unit } = useSettings();
  const ex = get(exerciseId);
  const [chosen, setChosen] = useState<ExerciseMetric>("e1rm");
  const [cardioChosen, setCardioChosen] = useState<CardioMetric>("distance");
  const cardio = isCardio(exerciseId);
  const [chosenRange, setRange] = useState<RangeKey>("3m");
  // Cardio shows a small trend over a fixed 3 months.
  const range: RangeKey = cardio ? "3m" : chosenRange;
  const sessions = useLiveQuery(() => exerciseSessions(exerciseId, 1000), [exerciseId]);
  // Bodyweight exercises are charted by reps only, so they get no metric switch.
  const bodyweight = sessions ? isBodyweightHistory(sessions) : false;
  const metric: ExerciseMetric = bodyweight ? "reps" : chosen;

  const data = useMemo(() => {
    if (!sessions) return [];
    const raw = cardio ? cardioSeries(sessions, cardioChosen) : exerciseSeries(sessions, metric);
    const pts = filterByRange(raw, range);
    const conv = (v: number) => (cardio || metric === "reps" ? v : dispNum(v, unit));
    return pts.map((p) => ({ date: p.date, label: new Date(p.date).toLocaleDateString(undefined, { day: "numeric", month: "short" }), value: conv(p.value) }));
  }, [sessions, metric, range, unit, cardio, cardioChosen]);

  const suffix = metric === "reps" ? "" : ` ${unit}`;
  const metricLabel = cardio ? CARDIO_METRICS.find((m) => m.value === cardioChosen)?.label : bodyweight ? "Most reps" : METRICS.find((m) => m.value === metric)?.label;
  const best = data.length ? Math.max(...data.map((d) => d.value)) : 0;
  const first = data[0]?.value ?? 0;
  const last = data.at(-1)?.value ?? 0;

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="card w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-b-none sm:rounded-b-2xl p-4 pb-safe" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 mb-3">
          <h2 className="flex-1 text-lg font-bold leading-tight">{ex?.name ?? exerciseId} — Progress</h2>
          <button className="size-9 rounded-full bg-surface-2 text-lg" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="flex items-center gap-3 mb-3">
          <ExerciseDemo urls={ex?.image_urls.slice(0, 1) ?? []} alt={ex?.name ?? ""} muscle={ex?.muscle_groups[0]} small />
          <p className="text-sm text-muted">{ex?.muscle_groups.join(", ")}</p>
        </div>

        {cardio ? (
          sessions && (
            <div className="flex items-center justify-between gap-3 mb-2">
              <Segmented value={cardioChosen} onChange={setCardioChosen} options={CARDIO_METRICS} />
              <span className="text-xs text-muted shrink-0">Last 3 months</span>
            </div>
          )
        ) : (
          <>
            {sessions &&
              (bodyweight ? (
                <p className="text-xs text-muted mb-2">Most reps in one set</p>
              ) : (
                <div className="overflow-x-auto no-scrollbar -mx-1 px-1 mb-2">
                  <Segmented value={chosen} onChange={setChosen} options={METRICS} />
                </div>
              ))}
            <select className="field w-auto py-1.5 text-sm mb-2" value={range} onChange={(e) => setRange(e.target.value as RangeKey)}>
              {RANGES.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </select>
          </>
        )}

        {data.length === 0 ? (
          <p className="text-sm text-muted py-10 text-center">No sessions in this range.</p>
        ) : (
          <>
            {cardio ? (
              <div className="card rounded-xl p-3 text-text">
                <div className="h-[70px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data} margin={{ top: 6, right: 6, left: 6, bottom: 6 }}>
                      {/* Hidden axis so the line fills the height instead of starting at 0. */}
                      <YAxis hide domain={["dataMin", "dataMax"]} />
                      <Line type="monotone" dataKey="value" stroke="currentColor" strokeWidth={2} dot={(p) => (p.index === data.length - 1 ? <circle key={p.index} cx={p.cx} cy={p.cy} r={3} fill="currentColor" /> : <g key={p.index} />)} activeDot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex justify-between text-xs text-muted mt-1">
                  <span>{data[0].label}</span>
                  <span>{data.at(-1)?.label}</span>
                </div>
              </div>
            ) : (
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="#e5e7eb" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#6b7280" }} tickLine={false} axisLine={{ stroke: "#e5e7eb" }} minTickGap={24} />
                    <YAxis width={40} tick={{ fontSize: 10, fill: "#6b7280" }} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
                    <Tooltip formatter={(v) => [`${v}${suffix}`, metricLabel]} contentStyle={{ borderRadius: 12, border: "1px solid #e5e7eb", fontSize: 12 }} />
                    <Line type="monotone" dataKey="value" stroke="#111111" strokeWidth={2} dot={{ r: 3, fill: "#111111" }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="grid grid-cols-3 gap-2 text-center mt-2">
              <Stat label="Latest" value={cardio ? fmtCardioValue(cardioChosen, last) : `${last}${suffix}`} />
              <Stat label="Best" value={cardio ? fmtCardioValue(cardioChosen, best) : `${best}${suffix}`} />
              <Stat label="Change" value={cardio ? fmtCardioChange(cardioChosen, last - first) : `${last - first >= 0 ? "+" : ""}${Math.round((last - first) * 10) / 10}${suffix}`} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-surface-2 py-2">
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="font-semibold text-sm">{value}</p>
    </div>
  );
}
