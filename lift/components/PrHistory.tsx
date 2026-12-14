"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { exerciseSessions } from "@/lib/history";
import { useSettings } from "@/lib/settings";
import { fmtWeight } from "@/lib/units";
import { fmtDuration, fmtKm, fmtPace, isCardioSet, pace } from "@/lib/cardio";
import { CARDIO_PR_LABEL } from "@/lib/prs";

type PrRecord = { label: string; value: string; when: string; detail?: string };

/**
 * Your record for one exercise: heaviest set, or most reps when no weight was ever logged.
 * Cardio logged as time and distance shows its own records: longest time, longest
 * distance and best pace (efforts of 1 km or more).
 */
export function PrHistory({ exerciseId }: { exerciseId: string }) {
  const { unit } = useSettings();
  const sessions = useLiveQuery(() => exerciseSessions(exerciseId, 500), [exerciseId]);
  if (!sessions || sessions.length === 0) return null;

  // The year is only shown for an older record.
  const date = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, d.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  };

  let heaviest = { weight: 0, reps: 0, when: "" };
  let mostReps = { weight: 0, reps: 0, when: "" };

  let longest = { sec: 0, when: "" };
  let farthest = { km: 0, when: "" };
  let fastest = { pace: 0, km: 0, when: "" };

  for (const s of sessions) {
    for (const set of s.sets) {
      if (!set.is_warmup && isCardioSet(set)) {
        const sec = set.duration_sec ?? 0;
        const km = set.distance_km ?? 0;
        const p = pace(sec, km);
        if (sec > longest.sec) longest = { sec, when: s.workout.started_at };
        if (km > farthest.km) farthest = { km, when: s.workout.started_at };
        if (p > 0 && (!fastest.pace || p < fastest.pace)) fastest = { pace: p, km, when: s.workout.started_at };
        continue;
      }
      if (set.is_warmup || set.reps <= 0) continue;
      if (set.weight > heaviest.weight) heaviest = { weight: set.weight, reps: set.reps, when: s.workout.started_at };
      if (set.reps > mostReps.reps) mostReps = { weight: set.weight, reps: set.reps, when: s.workout.started_at };
    }
  }

  let record: PrRecord | null = null;
  if (heaviest.weight > 0)
    record = { label: "Heaviest", value: fmtWeight(heaviest.weight, unit), detail: `${heaviest.reps} reps`, when: heaviest.when };
  else if (mostReps.reps > 0) record = { label: "Most reps", value: `${mostReps.reps} reps`, when: mostReps.when };

  const records: PrRecord[] = [
    ...(longest.sec > 0 ? [{ label: CARDIO_PR_LABEL.duration, value: fmtDuration(longest.sec), when: longest.when }] : []),
    ...(farthest.km > 0 ? [{ label: CARDIO_PR_LABEL.distance, value: fmtKm(farthest.km), when: farthest.when }] : []),
    ...(fastest.pace > 0 ? [{ label: CARDIO_PR_LABEL.pace, value: fmtPace(fastest.pace), detail: fmtKm(fastest.km), when: fastest.when }] : []),
    ...(record ? [record] : []),
  ];
  if (!records.length) return null;

  return (
    <section className="card p-4 mt-4">
      <h2 className="font-semibold">Records</h2>
      {records.map((record) => (
      <div key={record.label} className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 p-2.5 mt-2.5">
        <div>
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0zM17 5h3v2a3 3 0 01-3 3M7 5H4v2a3 3 0 003 3" />
            </svg>
            {record.label}
          </p>
          <p className="text-lg font-bold mt-1 tabular-nums">{record.value}</p>
        </div>
        <div className="text-right text-[11px] text-muted">
          {record.detail && <p>{record.detail}</p>}
          <p>{date(record.when)}</p>
        </div>
      </div>
      ))}
    </section>
  );
}
