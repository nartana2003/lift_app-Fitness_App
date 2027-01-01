"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
import { PLATEAU_APPLIED_KEY } from "@/lib/lighterWeek";
import { nextTargetFor, nextTargetMap, setNextTarget, undoNextTarget, type NextTarget } from "@/lib/nextTarget";
import { db } from "@/lib/offline/db";
import { parseRepRange, repeatsLast, type LoggedSession, type Suggestion } from "@/lib/overload";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import type { WorkoutLite } from "@/lib/progress";
import { listRoutines } from "@/lib/routines";
import { useSettings } from "@/lib/settings";
import { PLATEAU_DISMISSED_KEY, repTargetFor, workoutAdvice } from "@/lib/stallRule";
import { stalledLifts, type StalledLift, type WeekStart } from "@/lib/summary";
import { highLoadMuscle, weeklyLoad } from "@/lib/trainingLoad";
import { dispNum, fmtWeight, type Unit } from "@/lib/units";
import { StallAdvice } from "./FoodReason";
import { Section } from "./SummaryParts";

const kgText = (kg: number, unit: Unit) => `${dispNum(kg, unit)} ${unit}`;

/** routine_id picks the rep target the next workout uses. */
export type SummaryWorkout = WorkoutLite & { routine_id?: string | null };

/** What the workout's suggestion box shows for the lift today. */
type Offer = { advice: string } | { suggestion: Suggestion; repeat: boolean };

/** "3×8 @ 37.5kg", as the workout's box writes it. */
const targetText = (s: Pick<Suggestion, "sets" | "reps" | "weight">, unit: Unit) => `${s.sets}×${s.reps} @ ${fmtWeight(s.weight, unit)}`;

/**
 * The lifts stalled at `at` (the period's end, or now), each with what the workout's
 * suggestion box would show for it today (lib/stallRule.ts workoutAdvice). Use keeps that
 * suggestion as the start of the lift's next workout (lib/nextTarget.ts). A lift that moved
 * again since only shows that it was stalled then.
 */
export function StalledSection({ workouts, weekStart, at, now }: { workouts: SummaryWorkout[]; weekStart: WeekStart; at: Date; now: Date }) {
  const { get } = useCatalogue();
  const { unit, suggestions } = useSettings();
  const stored = useLiveQuery(async () => {
    const [[applied, dismissed], next, routines, active] = await Promise.all([
      db.meta.bulkGet([PLATEAU_APPLIED_KEY, PLATEAU_DISMISSED_KEY]),
      nextTargetMap(),
      listRoutines(),
      db.active.get("active"),
    ]);
    return { applied: applied?.value, dismissed: (dismissed?.value as string[] | undefined) ?? [], next, routines, active };
  }, []);
  const then = useMemo(() => stalledLifts(workouts, at), [workouts, at]);
  const today = useMemo(() => (at === now ? then : stalledLifts(workouts, now)), [workouts, at, now, then]);
  const load = useMemo(() => weeklyLoad(workouts, get, weekStart, now), [workouts, get, weekStart, now]);

  if (!stored) return null;
  const shown = then.filter((l) => !stored.dismissed.includes(l.plateau.exerciseId));
  if (!shown.length) return null;

  /** The lift's finished sessions, newest first, as the workout reads them (lib/history.ts exerciseSessions). */
  const sessionsOf = (id: string): LoggedSession[] =>
    workouts
      .filter((w) => w.ended_at)
      .map((w) => ({ date: w.started_at, sets: w.exercises.filter((e) => e.exercise_id === id).flatMap((e) => e.sets) }))
      .filter((s) => s.sets.length)
      .sort((a, b) => b.date.localeCompare(a.date));

  function rowFor(id: string): { done: NextTarget | null; offer: Offer | null } {
    const sessions = sessionsOf(id);
    const done = nextTargetFor(stored!.next, id, sessions[0]?.date);
    if (done || !today.some((l) => l.plateau.exerciseId === id)) return { done, offer: null };
    const ex = get(id);
    // allWorkouts() is newest first, so this is the lift's last session.
    const lastRoutine = workouts.find((w) => w.exercises.some((e) => e.exercise_id === id))?.routine_id;
    const range = parseRepRange(repTargetFor(stored!.active?.exercises.find((e) => e.exercise_id === id)?.target_reps, stored!.routines, id, lastRoutine));
    const { suggestion, stall } = workoutAdvice({
      exerciseId: id,
      sessions,
      range,
      equipment: ex?.equipment ?? "Other",
      muscles: ex?.muscle_groups,
      highLoad: highLoadMuscle(load, ex?.muscle_groups),
      suggestions,
      applied: stored!.applied,
      dismissed: stored!.dismissed,
      next: null,
      now,
    });
    if (stall) return { done: null, offer: { advice: stall.advice } };
    return { done: null, offer: suggestion ? { suggestion, repeat: repeatsLast(suggestion, sessions[0].sets) } : null };
  }

  return (
    <Section title="Stalled lifts">
      <ul className="divide-y divide-border">
        {shown.map((l) => {
          const id = l.plateau.exerciseId;
          const { done, offer } = rowFor(id);
          // The key gives the row a fresh start once a Use or its undo shows.
          return <StalledRow key={`${id} ${done?.set_at ?? ""}`} lift={l} name={get(id)?.name ?? id} unit={unit} done={done} offer={offer} />;
        })}
      </ul>
    </Section>
  );
}

function StalledRow({ lift, name, unit, done, offer }: { lift: StalledLift; name: string; unit: Unit; done: NextTarget | null; offer: Offer | null }) {
  const { plateau: p, weight, reps } = lift;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  // Stays busy after a success, until the stored change reaches the screen: a second tap must not apply twice.
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(false);
    try {
      await work();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  const flat = p.advice === FATIGUE_ADVICE ? "getting harder" : `flat for ${p.weeks} week${p.weeks === 1 ? "" : "s"}`;
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="text-xs text-muted">
            {weight > 0 ? `${kgText(weight, unit)} x ${reps}` : `${reps} reps`}, {flat}
          </p>
        </div>
        <Spark points={lift.trend} />
      </div>
      {done ? (
        <div className="mt-2 rounded-xl bg-surface-2 p-3" role="status">
          <div className="flex items-center gap-2">
            <svg viewBox="0 0 24 24" className="size-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m5 12 5 5 9-10" />
            </svg>
            <p className="flex-1 text-[15px] font-bold">Set for your next workout</p>
            <button type="button" className="-my-2 min-h-11 px-1 text-[13px] text-muted underline" disabled={busy} onClick={() => run(() => undoNextTarget(p.exerciseId, done.set_at))}>
              Undo
            </button>
          </div>
          <p className="mt-1 text-[13px]">
            Your next workout with {name} starts at {targetText(done, unit)}.
          </p>
        </div>
      ) : (
        offer && (
          <div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-[13px]">
            {"advice" in offer ? (
              <StallAdvice advice={offer.advice}>{(text) => <p>{text}</p>}</StallAdvice>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] uppercase tracking-wide text-muted">{offer.repeat ? "Repeat last session" : "Suggestion"}</p>
                  <p className="font-semibold tabular-nums">{targetText(offer.suggestion, unit)}</p>
                  {(offer.suggestion.held || offer.suggestion.timeOff) && <p className="text-xs text-muted">{offer.suggestion.reason}</p>}
                </div>
                <button
                  type="button"
                  className="-my-1.5 min-h-11 shrink-0 disabled:opacity-50"
                  aria-label={`Use for next workout: ${targetText(offer.suggestion, unit)}`}
                  disabled={busy}
                  onClick={() => run(() => setNextTarget(p.exerciseId, offer.suggestion))}
                >
                  <span className="block rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-ink">Use</span>
                </button>
              </>
            )}
          </div>
        )
      )}
      {error && <p role="alert" className="mt-1 text-xs text-bad">That did not work. Nothing was changed.</p>}
    </li>
  );
}

/** The last sessions as a small line, flat when nothing moved. */
function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  // At least a tenth of the lift from bottom to top, so tiny wobbles stay flat.
  const span = Math.max(Math.max(...points) - min, min * 0.1, 1);
  const xy = points.map((v, i) => [3 + (i * 58) / (points.length - 1), 23 - ((v - min) / span) * 18]);
  const [x, y] = xy[xy.length - 1];
  return (
    <svg viewBox="0 0 66 28" className="h-7 w-[66px] shrink-0" fill="none" aria-hidden>
      <polyline points={xy.map((p) => p.map((n) => n.toFixed(1)).join()).join(" ")} stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x} cy={y} r={3} fill="currentColor" />
    </svg>
  );
}
