"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
import { useGoals } from "@/lib/goals";
import { activeLighterWeek } from "@/lib/lighterWeek";
import { db } from "@/lib/offline/db";
import { parseRepRange, suggest } from "@/lib/overload";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import type { WorkoutLite } from "@/lib/progress";
import { listRoutines } from "@/lib/routines";
import { useSettings } from "@/lib/settings";
import { PLATEAU_DISMISSED_KEY, fixInProgress, followsWorkout, repTargetFor } from "@/lib/stallRule";
import { stalledLifts, type StalledLift, type WeekStart } from "@/lib/summary";
import { highLoadMuscle, weeklyLoad } from "@/lib/trainingLoad";
import { dispNum, fmtWeight, type Unit } from "@/lib/units";
import { APPLIED_KEY, MAX_ROUTINE_SETS, applyFixToRoutine, describeFix, type AppliedFix, type Fix } from "./PlateauCard";
import { UNDO_KEY, applyWithUndo, ruleFixFor, undoApplied, undoable, type AppliedChange } from "./stallFix";
import { Section } from "./SummaryParts";

const kgText = (kg: number, unit: Unit) => `${dispNum(kg, unit)} ${unit}`;

/** routine_id picks the rep target the next workout uses. */
export type SummaryWorkout = WorkoutLite & { routine_id?: string | null };

/** What to offer for a lift that is stalled today. */
type Offer = { text: string } | { fix: Fix; sets: number; reps: string; weight: number | null; inRoutine: boolean };

/** A change made here that can still be undone, and the weight the next workout will suggest. */
type Done = { change: AppliedChange; rec: AppliedFix; weight: number | null };

/**
 * The lifts stalled at `at` (the period's end, or now). The way out is worked out from
 * today's data, since it changes today's routines: a lift that moved again since only
 * shows that it was stalled then.
 */
export function StalledSection({ workouts, weekStart, at, now }: { workouts: SummaryWorkout[]; weekStart: WeekStart; at: Date; now: Date }) {
  const { get } = useCatalogue();
  const { unit, suggestions } = useSettings();
  const goal = useGoals().goalType;
  const stored = useLiveQuery(async () => {
    const [[applied, dismissed, undo], routines, active] = await Promise.all([
      db.meta.bulkGet([APPLIED_KEY, PLATEAU_DISMISSED_KEY, UNDO_KEY]),
      listRoutines(),
      db.active.get("active"),
    ]);
    return {
      applied: (applied?.value as Record<string, AppliedFix> | undefined) ?? {},
      dismissed: (dismissed?.value as string[] | undefined) ?? [],
      undo: (undo?.value as Record<string, AppliedChange> | undefined) ?? {},
      routines,
      active,
    };
  }, []);
  const then = useMemo(() => stalledLifts(workouts, at), [workouts, at]);
  const today = useMemo(() => (at === now ? then : stalledLifts(workouts, now)), [workouts, at, now, then]);
  const load = useMemo(() => weeklyLoad(workouts, get, weekStart, now), [workouts, get, weekStart, now]);

  if (!stored) return null;
  const shown = then.filter((l) => !stored.dismissed.includes(l.plateau.exerciseId));
  if (!shown.length) return null;

  /** The rep target the next workout uses for the lift, and what it suggests for a target. */
  function nextWorkout(id: string) {
    const ex = get(id);
    // allWorkouts() is newest first, so this is the lift's last session.
    const lastRoutine = workouts.find((w) => w.exercises.some((e) => e.exercise_id === id))?.routine_id;
    const target = repTargetFor(stored!.active?.exercises.find((e) => e.exercise_id === id)?.target_reps, stored!.routines, id, lastRoutine);
    const next = (recent: StalledLift["recent"], reps?: string) =>
      suggest(recent, parseRepRange(reps), ex?.equipment ?? "Other", ex?.muscle_groups, now, highLoadMuscle(load, ex?.muscle_groups), (kg) => fmtWeight(kg, unit));
    return { ex, lastRoutine, target, next };
  }

  function doneFor(id: string): Done | null {
    const change = undoable(stored!.undo[id], stored!.applied, stored!.routines, now);
    if (!change) return null;
    const lift = today.find((l) => l.plateau.exerciseId === id);
    const { target, next } = nextWorkout(id);
    return { change, rec: stored!.applied[id], weight: suggestions && lift ? (next(lift.recent, target)?.weight ?? null) : null };
  }

  function offerFor(id: string): Offer | null {
    const lift = today.find((l) => l.plateau.exerciseId === id);
    if (!lift || !stored) return null;
    const { applied, routines } = stored;
    if (fixInProgress(applied, id, now) || activeLighterWeek(applied, id, now)) return { text: `Already changed: ${applied[id].headline}.` };
    const { ex, lastRoutine, target, next } = nextWorkout(id);
    // Where the workout already moves the weight, say the same as the workout and the Stalled lifts card.
    const s = suggestions ? next(lift.recent, target) : null;
    if (s && followsWorkout(lift.plateau, s, lift.recent)) return { text: s.reason };
    const fix = ruleFixFor(lift, goal, ex?.equipment ?? "Other");
    if (!fix) return { text: FATIGUE_ADVICE };
    const all = routines.filter((r) => r.exercises.some((e) => e.exercise_id === id));
    const having = all.find((r) => r.id === lastRoutine) ?? all[0];
    const after = having && applyFixToRoutine(having.exercises, id, fix)?.find((e) => e.exercise_id === id);
    // Not in a routine: the sets done last time, but one session with a lot of them (or the lift logged twice) is no plan.
    const had = having?.exercises.find((e) => e.exercise_id === id)?.target_sets ?? lift.recent[lift.recent.length - 1].sets.length;
    const sets = after?.target_sets ?? Math.min(MAX_ROUTINE_SETS, had + (fix.extra_sets ?? 0));
    // No room for another set: the other half of the rule's advice.
    if (fix.kind === "extra_set" && sets <= had) return { text: `Aim for one more rep per set${lift.plateau.reps ? "" : " before adding weight"}.` };
    const reps = after?.target_reps ?? (fix.rep_range ? `${fix.rep_range.min}-${fix.rep_range.max}` : (target ?? "8-12"));
    return {
      fix,
      sets,
      reps,
      // The weight the next workout will suggest for those reps (routines store none); none with suggestions off.
      weight: suggestions ? (next(lift.recent, reps)?.weight ?? null) : null,
      inRoutine: !!having,
    };
  }

  return (
    <Section title="Stalled lifts">
      <ul className="divide-y divide-border">
        {shown.map((l) => {
          const id = l.plateau.exerciseId;
          const done = doneFor(id);
          // The key gives the row a fresh start once a change or its undo shows.
          return <StalledRow key={`${id} ${done?.change.appliedAt ?? ""}`} lift={l} name={get(id)?.name ?? id} unit={unit} done={done} offer={done ? null : offerFor(id)} />;
        })}
      </ul>
    </Section>
  );
}

function StalledRow({ lift, name, unit, done, offer }: { lift: StalledLift; name: string; unit: Unit; done: Done | null; offer: Offer | null }) {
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
  const apply = (fix: Fix) => run(() => applyWithUndo(p.exerciseId, fix, describeFix(fix, () => undefined, unit, !!p.reps)));
  const undo = () => run(() => undoApplied(done!.change));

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
            <p className="flex-1 text-[15px] font-bold">
              {done.rec.kind === "deload" ? (p.reps ? "Easier week started" : "Lighter week started") : done.change.routines.length === 1 ? "Routine updated" : "Routines updated"}
            </p>
            <button type="button" className="-my-2 min-h-11 px-1 text-[13px] text-muted underline" disabled={busy} onClick={undo}>
              Undo
            </button>
          </div>
          <p className="mt-1 text-[13px]">{changeText(done, name, unit)}</p>
        </div>
      ) : (
        offer && (
          <div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-[13px]">
            {"text" in offer ? (
              <p>{offer.text}</p>
            ) : (
              <>
                <p className="min-w-0 flex-1">
                  Try{" "}
                  <b>
                    {offer.fix.kind === "deload"
                      ? p.reps
                        ? `an easier week, ${offer.fix.deload_percent}% of your reps`
                        : `a lighter week at ${offer.fix.deload_weight === null ? `${offer.fix.deload_percent}%` : kgText(offer.fix.deload_weight, unit)}`
                      : `${offer.sets} x ${offer.reps}${offer.weight ? ` at ${kgText(offer.weight, unit)}` : ""}`}
                  </b>
                  {offer.fix.kind !== "deload" && !offer.inRoutine && <span className="block text-xs text-muted">Not in any of your routines.</span>}
                </p>
                {(offer.fix.kind === "deload" || offer.inRoutine) && (
                  <button type="button" className="-my-1.5 min-h-11 shrink-0 disabled:opacity-50" disabled={busy} onClick={() => apply(offer.fix)}>
                    <span className="block rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-ink">
                      {offer.fix.kind === "deload" ? (p.reps ? "Start easier week" : "Start lighter week") : "Use in routine"}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        )
      )}
      {error && <p role="alert" className="mt-1 text-xs text-bad">That did not work. Nothing was changed.</p>}
    </li>
  );
}

/** "Push day now has 4 sets of 5-8 for Overhead Press. Your next workout suggests 42.5 kg." */
function changeText({ change: c, rec, weight }: Done, name: string, unit: Unit): string {
  if (rec.kind === "deload") return `Your next workouts suggest ${rec.deload_weight == null ? `about ${rec.deload_percent}% of your usual reps` : `about ${kgText(rec.deload_weight, unit)}`} for ${name} for a week.`;
  const parts = c.routines.map((r) => {
    const e = r.after.find((x) => x.exercise_id === c.exerciseId)!;
    return `${r.name} now has ${e.target_sets} set${e.target_sets === 1 ? "" : "s"} of ${e.target_reps}`;
  });
  return `${parts.join(", ")} for ${name}.${weight ? ` Your next workout suggests ${kgText(weight, unit)}.` : ""}`;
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
