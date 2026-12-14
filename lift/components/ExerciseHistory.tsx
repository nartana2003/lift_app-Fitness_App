"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Collapsible } from "@/components/Collapsible";
import { ExerciseProgressModal } from "@/components/progress/ExerciseProgressModal";
import { exerciseSessions } from "@/lib/history";
import { useSettings } from "@/lib/settings";
import { dispNum } from "@/lib/units";
import { cardioText, isCardioSet } from "@/lib/cardio";

const dayMonth = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * Opens the same progress sheet as Progress > Exercises. Never logged: a short note instead.
 * Last time is shown in the workout, and the records and sessions are in Records and History.
 */
export function ViewProgress({ exerciseId }: { exerciseId: string }) {
  const [open, setOpen] = useState(false);
  const sessions = useLiveQuery(() => exerciseSessions(exerciseId, 200), [exerciseId]);
  if (!sessions) return null;
  if (sessions.length === 0) {
    return <p className="card p-4 mt-4 text-sm text-muted">You haven&apos;t logged this exercise yet.</p>;
  }

  return (
    <>
      <button type="button" className="btn-ghost w-full mt-4" onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />
        </svg>
        View progress
      </button>
      {open && <ExerciseProgressModal exerciseId={exerciseId} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The last 3 sessions for the exercise, collapsed until opened. The subtitle counts them all. */
export function SessionLog({ exerciseId }: { exerciseId: string }) {
  const { unit } = useSettings();
  const sessions = useLiveQuery(() => exerciseSessions(exerciseId, 200), [exerciseId]);
  if (!sessions || sessions.length === 0) return null;

  return (
    <div className="mt-4">
      <Collapsible title="History" subtitle={`${sessions.length} session${sessions.length === 1 ? "" : "s"}`}>
        <ul className="space-y-1.5 text-sm">
          {sessions.slice(0, 3).map((s) => (
            <li key={s.workout.id} className="flex justify-between gap-2 rounded-xl bg-surface-2 px-3 py-2">
              <span className="text-muted">{dayMonth(s.workout.started_at)}</span>
              <span className="truncate">
                {s.sets.filter((x) => !x.is_warmup).map((x) => (isCardioSet(x) ? cardioText(x) : `${x.reps}×${dispNum(x.weight, unit)}`)).join(s.sets.some(isCardioSet) ? " · " : ", ")}
              </span>
            </li>
          ))}
        </ul>
      </Collapsible>
    </div>
  );
}
