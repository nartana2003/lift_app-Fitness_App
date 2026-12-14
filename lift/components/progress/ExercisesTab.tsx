"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ExerciseDemo } from "@/components/ExerciseDemo";
import { useCatalogue } from "@/lib/catalogue";
import { loggedExercises } from "@/lib/history";
import { ExerciseProgressModal } from "./ExerciseProgressModal";

export function ExercisesTab() {
  const { get } = useCatalogue();
  const logged = useLiveQuery(() => loggedExercises(), []);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");

  const rows = useMemo(
    () => (logged ?? []).filter((r) => !q.trim() || (get(r.exercise_id)?.name ?? "").toLowerCase().includes(q.trim().toLowerCase())),
    [logged, q, get],
  );

  if (!logged) return null;
  if (logged.length === 0) {
    return <p className="card p-4 text-sm text-muted">Exercises you log will appear here with a progress chart for each.</p>;
  }

  return (
    <>
      <input className="field rounded-full mb-3" placeholder="Search your exercises" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="space-y-2">
        {rows.map((r) => {
          const ex = get(r.exercise_id);
          return (
            <li key={r.exercise_id}>
              <button className="card w-full flex items-center gap-3 p-2.5 text-left" onClick={() => setOpen(r.exercise_id)}>
                <ExerciseDemo urls={ex?.image_urls.slice(0, 1) ?? []} alt={ex?.name ?? ""} muscle={ex?.muscle_groups[0]} small />
                <span className="flex-1 min-w-0">
                  <span className="block font-semibold truncate">{ex?.name ?? r.exercise_id}</span>
                  <span className="block text-xs text-muted truncate">
                    {ex?.muscle_groups.join(", ")} · {r.count} session{r.count === 1 ? "" : "s"}
                  </span>
                </span>
                <span className="chip text-xs font-semibold">View Progress</span>
              </button>
            </li>
          );
        })}
      </ul>
      {open && <ExerciseProgressModal exerciseId={open} onClose={() => setOpen(null)} />}
    </>
  );
}
