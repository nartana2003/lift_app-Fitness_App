"use client";

import { useMemo, useState } from "react";
import { setCardioMinutes, useGoals } from "@/lib/goals";
import { addDays, startOfWeek } from "@/lib/stats";
import { useSettings } from "@/lib/settings";
import { cardioWeek, MAX_CARDIO_MINUTES, MIN_CARDIO_MINUTES, parseCardioMinutes } from "@/lib/cardioGoal";
import type { WorkoutLite } from "@/lib/progress";
import { CardioHistorySheet } from "./CardioHistorySheet";
import { EDIT_PILL, InfoHeading } from "./InfoHeading";

/** WHO 2020 guidelines on physical activity (Bull et al.), the source the note cites. */
const SOURCE_URL = "https://doi.org/10.1136/bjsports-2020-102955";

/** Cardio minutes this week against the user's weekly goal, with the km total. */
export function CardioGoalCard({ workouts }: { workouts: WorkoutLite[] }) {
  const { cardioMinutes: goal } = useGoals();
  const { weekStart } = useSettings();
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const { minutes, km } = useMemo(() => {
    const from = startOfWeek(new Date(), weekStart);
    return cardioWeek(workouts, from, addDays(from, 7));
  }, [workouts, weekStart]);
  const pct = Math.min(100, (minutes / goal) * 100);
  const parsed = draft === null ? null : parseCardioMinutes(draft);

  async function save() {
    if (parsed === null) return;
    await setCardioMinutes(parsed);
    setDraft(null);
  }

  return (
    <section className="card px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <InfoHeading
          title="Cardio goal"
          className="text-base font-bold"
          note="Aim for 150+ minutes of moderate cardio a week. Running and rope jumping count double."
          sourceUrl={SOURCE_URL}
          sourceLabel="World Health Organization guidelines, 2020"
        />
        {draft === null && (
          <button type="button" className={EDIT_PILL} aria-label="Edit cardio goal" onClick={() => setDraft(String(goal))}>
            Edit
          </button>
        )}
      </div>

      {draft !== null ? (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            className="field-compact w-20"
            type="number"
            inputMode="numeric"
            min={MIN_CARDIO_MINUTES}
            max={MAX_CARDIO_MINUTES}
            step={1}
            aria-label="Weekly cardio minutes"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoFocus
          />
          <span className="text-sm text-muted">min a week</span>
          {/* Drops to its own line on narrow phones. */}
          <div className="ml-auto flex gap-2">
            <button type="submit" className="btn-primary min-h-11 px-3 py-2 text-sm" disabled={parsed === null}>
              Save
            </button>
            <button type="button" className="btn-ghost min-h-11 px-3 py-2 text-sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setOpen(true)} aria-label={`Cardio history, ${minutes} of ${goal} minutes this week`} className="mt-1 block w-[calc(100%+1rem)] -mx-2 rounded-xl px-2 py-1.5 text-left active:bg-surface-2">
          <span className="flex items-baseline justify-between text-[13px] text-muted tabular-nums">
            <span>
              <b className="text-text">{minutes}</b> / {goal} min
            </span>
            <span>
              <b className="text-text">{km}</b> km
            </span>
          </span>
          <span className="mt-1.5 flex items-center gap-2">
            <span
              className="block h-1.5 flex-1 rounded-full bg-surface-2 overflow-hidden"
              role="progressbar"
              aria-label="Cardio minutes this week"
              aria-valuemin={0}
              aria-valuemax={goal}
              aria-valuenow={Math.min(minutes, goal)}
            >
              <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
            </span>
            <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </span>
        </button>
      )}
      {open && <CardioHistorySheet goal={goal} workouts={workouts} weekStart={weekStart} onClose={() => setOpen(false)} />}
    </section>
  );
}
