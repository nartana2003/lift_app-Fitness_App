"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
import type { Exercise } from "@/lib/exercises";
import { usePreferred } from "@/lib/favorites";
import { allTargets, useGoals } from "@/lib/goals";
import { addDays, addMonths, daysLeftInWeek, goalProgress, monthTargets, startOfMonth, startOfWeek, type GoalProgress } from "@/lib/stats";
import { periodStats, type WorkoutLite } from "@/lib/progress";
import { getSettings, useSettings } from "@/lib/settings";
import { getEquipment } from "@/lib/equipment";
import { inMuscleOrder, MUSCLE_GROUPS, type MuscleGroup } from "@/lib/muscles";
import { fmtSets } from "@/lib/muscleCredit";
import { isPrimary, usePrimaryMuscles } from "@/lib/muscleRoles";
import { db } from "@/lib/offline/db";
import { dayKey, getDay, planDay, weekDays } from "@/lib/planner";
import { createRoutine, deleteRoutine, getRoutine, lastRepsTarget, listRoutines } from "@/lib/routines";
import { bigFirst, CATCH_UP_NAME, CATCH_UP_SUFFIX, historyCounts, isCatchUpRoutine, loggedByDay, planCatchUp, sessionsThisWeek, usedByDay, type CatchUpPlan as CatchUpPlanData } from "@/lib/catchUp";
import { addPlannedSets, getActive, isAdded } from "@/lib/workout";
import { addParts, applySwaps, loadOpenDays, rememberScroll, restoreScroll, saveOpenDays, swapKey, type AddPart } from "@/lib/catchUpSwaps";
import { addedMuscles, addedStands, clearPlanStash, copyExercises, livePlan, reconcilePlan, recordAdded, savePlan, stashPlan, weekOf } from "@/lib/catchUpWeek";
import { writeAndQueue } from "@/lib/offline/sync";
import type { Swaps } from "@/lib/catchUpSwaps";
import { EDIT_PILL, InfoHeading } from "./InfoHeading";
import { MuscleHistorySheet } from "./MuscleHistorySheet";
import { GOALS_HREF } from "../coach/CoachCard";

/**
 * Done vs target sets per muscle, following the Progress Week/Month toggle. Week adds the
 * projection and a plan for what's behind; Month shows the month's sets against a scaled target.
 */
export function WeeklyGoalsCard({ workouts, mode = "week" }: { workouts: WorkoutLite[]; mode?: "week" | "month" }) {
  const month = mode === "month";
  const goals = useGoals();
  const { weekStart } = useSettings();
  const { get, exercises } = useCatalogue();
  const roles = usePrimaryMuscles();
  // Each of these is undefined until it has loaded; the plan waits so it never shows a first guess that then changes.
  const preferred = usePreferred();
  const equipment = useLiveQuery(getEquipment, []);
  const routines = useLiveQuery(() => listRoutines(), []);
  const from = dayKey(startOfWeek(new Date(), weekStart));
  const planned = useLiveQuery(() => db.planned_days.where("date").between(from, dayKey(addDays(new Date(from + "T00:00:00"), 6)), true, true).toArray(), [from]);
  // True while an add is being saved, so the plan stays put until it is done.
  const [adding, setAdding] = useState(false);
  // The plan's days when the add started: they key the plan while it is saved, so it never starts over mid-add.
  const [addingKey, setAddingKey] = useState<string | null>(null);
  // Whether a workout is in progress, and this week's saved plan: its swaps, what Catch up added on
  // each day and what is in already (null when nothing was added or swapped this week).
  const inProgress = useLiveQuery(async () => !!(await getActive()), []);
  const week = useLiveQuery(async () => (await db.catch_up_weeks.get(from))?.data ?? null, [from]);
  const ready = !!preferred && !!equipment && !!routines && !!planned && inProgress !== undefined && week !== undefined;

  // The muscle whose past weeks are open in the sheet.
  const [history, setHistory] = useState<string | null>(null);

  const rows = useMemo(() => {
    const now = new Date();
    const weekFrom = startOfWeek(now, weekStart);
    const monthFrom = startOfMonth(now);
    const [a, b] = month ? [monthFrom, addMonths(monthFrom, 1)] : [weekFrom, addDays(weekFrom, 7)];
    // Primary muscles get a full set, secondary ones half (lib/muscleCredit.ts).
    const stats = periodStats(workouts, a, b, (id) => get(id));
    const targets = allTargets(goals);
    return goalProgress(stats.sets_by_muscle, month ? monthTargets(targets, now) : targets);
  }, [workouts, goals, weekStart, get, month]);

  const daysLeft = daysLeftInWeek(new Date(), weekStart);
  const met = rows.filter((r) => r.status === "met").length;
  // A muscle with a goal of zero is listed with its sets, but is not one to meet.
  const tracked = rows.filter((r) => r.target > 0).length;
  const listed = inMuscleOrder(rows);
  const behind = rows.filter((r) => r.remaining > 0);
  const focusFirst = [...behind].sort((a, b) => {
    const fa = goals.focusMuscles.includes(a.muscle as never) ? 0 : 1;
    const fb = goals.focusMuscles.includes(b.muscle as never) ? 0 : 1;
    return fa - fb || b.remaining - a.remaining;
  });

  const days = daysLeftKeys(weekStart);
  const sessionsDone = sessionsThisWeek(workouts, weekStart);
  const plan = month ? null : planCatchUp({
    behind: focusFirst.filter((r) => isMuscleName(r.muscle)).map((r) => ({ muscle: r.muscle as MuscleGroup, remaining: r.remaining })),
    focus: goals.focusMuscles,
    days,
    closed: closedDay(new Date(), !!inProgress),
    planned: planned ?? [],
    sessionsPerWeek: goals.sessionsPerWeek,
    sessionsDone,
    routines: new Map((routines ?? []).map((r) => [r.id, r])),
    catalogue: exercises,
    history: historyCounts(workouts),
    favorites: preferred ?? [],
    dislikedIds: goals.dislikedIds,
    equipment: equipment ?? [],
    logged: loggedByDay(workouts, weekStart),
    // Sets put into a workout in progress are not counted here: the plan suggests them again and shows them
    // as added (isAdded), so counting them would move the same sets to other days.
    used: usedByDay(week?.added ?? {}, planned ?? []),
    // What Catch up added keeps its muscles' places, so once all of it is added Catch up hides.
    added: addedMuscles(week, planned ?? []),
  });
  // Once saved, the plan keeps its days and exercises for the week: days that passed or were trained
  // drop off, and it is brought in line with what is still behind (reconcilePlan): sets a muscle got
  // elsewhere since are trimmed, and sets of a missed day are planned again.
  // An Added mark counts while what Catch up put on that day is still planned there.
  // A day that is no longer a gym day (not planned and not one the plan would pick now) drops off too.
  const live = plan && ready ? livePlan(week ?? undefined, dayKey(new Date()), planned, loggedByDay(workouts, weekStart), plan.trainingDays) : null;
  const savedDone = (key: string) => !!week?.done.includes(key) && addedStands(week, planned ?? [], key.slice(0, 10));
  const addedAlready = (a: { date: string; exercise_id: string }) => {
    const pick = week?.swaps[swapKey(a.date, a.exercise_id)];
    return savedDone(swapKey(a.date, a.exercise_id)) || (!!pick && savedDone(`${swapKey(a.date, pick)}|${a.exercise_id}`));
  };
  // Every suggestion of the saved plan is added and all its days are still ahead: the week is planned.
  // It is kept as it is (not topped up or planned afresh) and Catch up hides; the bars show the added sets as planned.
  // Waits until the routines Catch up planned have loaded, so the bars count them by the time it hides.
  const addedAll =
    !!live &&
    live.additions.length > 0 &&
    live.additions.length === (week?.plan?.additions.length ?? 0) &&
    live.additions.every((a) => !!routines?.some((r) => r.id === week?.added[a.date]?.routine_id)) &&
    applySwaps(live.additions, week?.swaps ?? {}).every((a) => addParts(a).every((p) => savedDone(p.key)));
  const reconciled = plan && live && !addedAll ? reconcilePlan(live, plan, addedAlready, week?.swaps) : null;
  const saved = reconciled ?? live;
  const savedLeft = !!saved && applySwaps(saved.additions, week?.swaps ?? {}).some((a) => !addParts(a).every((p) => savedDone(p.key)));
  // Nothing left to add in the saved plan because its days passed, were trained or skipped:
  // the week is planned afresh, so Catch up never goes quiet while sets are still behind.
  const useSaved = !!saved && saved.additions.length > 0 && (savedLeft || adding || addedAll);
  const shown = plan && useSaved ? { ...plan, ...saved, unmet: reconciled?.unmet ?? (week?.plan?.unmet as CatchUpPlanData["unmet"] | undefined) ?? plan.unmet } : plan;
  // Swaps name the saved plan's suggestions; a plan made afresh starts without them (older swaps
  // kept without a plan still apply).
  const swaps: Swaps = useSaved || !week?.plan ? (week?.swaps ?? {}) : {};

  // Nothing planned or done and no workout this week: there is no week to fit sets into yet.
  const emptyWeek = ready && sessionsDone === 0 && !planned.some((p) => p.status === "planned" || p.status === "done");

  // Sets still to come this week: what the planned routines cover (copies with added sets
  // included) plus what the listed plan still has to add.
  const projected = new Map<string, number>();
  if (shown && ready && !shown.noSessionsLeft && !emptyWeek) {
    for (const c of shown.covered) projected.set(c.muscle, (projected.get(c.muscle) ?? 0) + c.sets);
    for (const a of applySwaps(shown.additions, swaps)) {
      const left = addParts(a).filter((p) => !(useSaved && savedDone(p.key))).reduce((n, p) => n + p.sets, 0);
      if (left > 0) projected.set(a.muscle, (projected.get(a.muscle) ?? 0) + left);
    }
  }

  return (
    <section className="card p-4">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <GoalsInfo month={month} />
          <p className="text-xs text-muted">
            {met} of {tracked} muscles met
            {!month && ` · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left this week`}
          </p>
        </div>
        <Link href={GOALS_HREF} className={EDIT_PILL} aria-label={month ? "Edit monthly goals" : "Edit weekly goals"}>
          Edit
        </Link>
      </div>

      {projected.size > 0 && (
        <p aria-label="Key" className="flex items-center gap-4 text-xs text-muted mb-3">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-2 w-5 rounded-full bg-muted" />
            Done
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-2 w-5 rounded-full bg-surface-2" style={HATCH} />
            Planned
          </span>
        </p>
      )}

      <p className="text-xs text-muted mb-1">Tap a muscle to see past weeks</p>
      {roles !== undefined && [
        { title: "Primary", list: listed.filter((r) => isPrimary(roles, r.muscle)) },
        { title: "Secondary", list: listed.filter((r) => !isPrimary(roles, r.muscle)) },
      ].map(
        ({ title, list }) =>
          list.length > 0 && (
            <div key={title}>
              <h3 className="mt-3 mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
              <ul aria-label={`${title} muscles`}>
                {list.map((r) => (
                  <GoalRow key={r.muscle} row={r} focus={goals.focusMuscles.includes(r.muscle as never)} projected={projected.get(r.muscle) ?? 0} onOpen={() => setHistory(r.muscle)} />
                ))}
              </ul>
            </div>
          ),
      )}

      {focusFirst.length === 0 && <p className="text-xs text-muted mt-4">All {month ? "monthly" : "weekly"} targets are met.</p>}
      {shown && focusFirst.length > 0 && !(addedAll && !adding) && (emptyWeek || !(ready && !shown.noSessionsLeft && shown.additions.length === 0 && !adding)) && (
        <>
          <h3 className="font-semibold mt-5 mb-1">Catch up</h3>
          {!ready ? null : shown.noSessionsLeft && shown.sessionsReached ? (
            <p className="text-xs text-muted">
              You have done your {goals.sessionsPerWeek} session{goals.sessionsPerWeek === 1 ? "" : "s"} this week, so no more are added.
            </p>
          ) : shown.noSessionsLeft ? (
            <p className="text-xs text-muted">No training days are left this week to add sets to.</p>
          ) : emptyWeek ? (
            <>
              <p className="text-xs text-muted">Plan this week&apos;s workouts and Catch up will fit the missing sets into them.</p>
              <Link href="/" className="btn-primary w-full py-2.5 text-sm mt-2">
                <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="16" rx="2" />
                  <path d="M16 3v4M8 3v4M3 10h18" />
                </svg>
                Plan your week
              </Link>
            </>
          ) : (
            <CatchUpPlan
              key={addingKey ?? shown.trainingDays.join()}
              plan={shown}
              fresh={!useSaved}
              reconciled={useSaved && !!reconciled?.changed}
              swaps={swaps}
              savedDone={useSaved ? savedDone : () => false}
              week={from}
              onAdding={(on) => {
                setAddingKey(on ? shown.trainingDays.join() : null);
                setAdding(on);
              }}
              get={get}
            />
          )}
        </>
      )}
      {shown && ready && !shown.noSessionsLeft && !emptyWeek && shown.unmet.length > 0 && <DidNotFit items={shown.unmet} />}
      {history && (
        <MuscleHistorySheet
          muscle={history}
          target={allTargets(goals)[history as MuscleGroup] ?? 0}
          workouts={workouts}
          planned={projected.get(history) ?? 0}
          weekStart={weekStart}
          muscleOf={get}
          onClose={() => setHistory(null)}
        />
      )}
    </section>
  );
}

/** Sets that no remaining training day has room for: the three biggest, with the rest one tap away. */
function DidNotFit({ items }: { items: { muscle: string; sets: number }[] }) {
  const [open, setOpen] = useState(false);
  const sorted = [...items].sort((a, b) => b.sets - a.sets);
  const more = sorted.length - 3;
  return (
    <div role="group" aria-label="Didn't fit this week" className="mt-4 rounded-2xl bg-surface-2 p-3">
      <p className="text-sm font-semibold">Didn&apos;t fit this week</p>
      <ul className="mt-1 flex flex-wrap items-center gap-x-1.5">
        {(open ? sorted : sorted.slice(0, 3)).map((c) => (
          <li key={c.muscle} className="flex min-h-11 items-center">
            <span className="rounded-full bg-surface px-2.5 py-1 text-xs">
              {c.muscle} <span className="text-muted tabular-nums">{fmtSets(c.sets)}</span>
            </span>
          </li>
        ))}
        {more > 0 && (
          <li>
            <button type="button" className="inline-flex min-h-11 min-w-11 items-center" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span className="rounded-full bg-surface px-2.5 py-1 text-xs text-muted">{open ? "Show less" : `${more} more`}</span>
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

/** ACSM 2026 Position Stand on resistance training (Currier et al.), the source the note cites. */
const SOURCE_URL = "https://doi.org/10.1249/MSS.0000000000003897";

/** The card heading with an info icon that opens a short note on how goals are tracked. */
function GoalsInfo({ month }: { month: boolean }) {
  return (
    <InfoHeading
      title={month ? "Monthly goals" : "Weekly goals"}
      className="text-lg font-bold"
      note={`10+ sets per muscle each week is a good target. Yours adjusts to your goal, experience, days and muscle size.${month ? " The monthly target is the weekly one scaled to the days in the month." : ""}`}
      sourceUrl={SOURCE_URL}
      sourceLabel="American College of Sports Medicine, 2026"
    />
  );
}

const HATCH = { backgroundImage: "repeating-linear-gradient(135deg, var(--muted) 0 2px, transparent 2px 5px)" };

function GoalRow({ row, focus, projected, onOpen }: { row: GoalProgress; focus: boolean; projected: number; onOpen: () => void }) {
  const noGoal = row.target <= 0;
  const target = Math.max(1, row.target);
  const pct = Math.min(100, (row.done / target) * 100);
  // Only the part of the projection that fits under the target is drawn.
  const ahead = Math.min(Math.max(0, projected), Math.max(0, target - row.done));
  const aheadPct = (ahead / target) * 100;
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`${row.muscle} history`} className="flex w-full h-7 items-center gap-2 rounded-lg text-sm text-left active:bg-surface-2">
        <span className="w-28 shrink-0 truncate">
          {row.muscle}
          {focus && <span className="text-muted"> ★</span>}
        </span>
        {noGoal ? (
          <span className="flex-1" />
        ) : (
          <span
            className="relative flex-1 h-2 rounded-full bg-surface-2 overflow-hidden"
            aria-label={ahead > 0 ? `${fmtSets(row.done)} of ${row.target} done, ${fmtSets(ahead)} more projected` : undefined}
          >
            {ahead > 0 && <span className="absolute inset-y-0" style={{ left: `${pct}%`, width: `${aheadPct}%`, ...HATCH }} />}
            <span
              className={`absolute inset-y-0 left-0 rounded-full ${row.status === "met" ? "bg-accent" : "bg-muted"}`}
              style={{ width: `${pct}%` }}
            />
          </span>
        )}
        <span className="w-14 text-right text-xs text-muted tabular-nums">
          {noGoal ? `${fmtSets(row.done)} ${row.done === 1 ? "set" : "sets"}` : `${fmtSets(row.done)}/${row.target}`}
        </span>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Catch-up plan: sets to add on the training days left this week (lib/catchUp.ts),
// with a one-tap add per day.
// ---------------------------------------------------------------------------

export type GapAddition = { exercise_id: string; muscle: MuscleGroup; date: string; sets: number; reason: string; also?: MuscleGroup[]; parts?: AddPart[] };

const isMuscleName = (m: unknown): m is MuscleGroup => typeof m === "string" && (MUSCLE_GROUPS as readonly string[]).includes(m);

/** Today and the rest of this week as local YYYY-MM-DD keys. */
export function daysLeftKeys(weekStart: 0 | 1, now = new Date()): string[] {
  const today = dayKey(now);
  return weekDays(weekStart, now)
    .map(dayKey)
    .filter((k) => k >= today);
}

/** From this local hour Catch up adds nothing to today, unless a workout is in progress. */
const LATE_HOUR = 20;

/** Today's key when it takes no new catch-up additions any more, else undefined. */
export function closedDay(now: Date, inProgress: boolean): string | undefined {
  return now.getHours() >= LATE_HOUR && !inProgress ? dayKey(now) : undefined;
}

const weekdayLabel = (key: string) => new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });

/**
 * Puts one day's additions into a workout, local-first:
 * - today with a workout in progress: an exercise already in it gets the extra sets, a new one is
 *   appended with its planned sets; each addition goes in once, however often it is tapped;
 * - a day with a planned routine: a copy of that routine plus the additions is
 *   planned on that day instead, so the saved routine itself is never changed (the copy
 *   records the routine it came from: lib/catchUpWeek.ts rebuilds it when that routine
 *   is edited and puts the routine back on the day once the week is over);
 * - a free day: a new "Catch up" routine is created and planned on it.
 * New exercises go in the order given (the card puts compound ones first) with target reps from
 * last time, else 8-12; the routine's own exercises keep their order and reps.
 * Days already done, skipped or moved are left alone.
 * Safe to repeat: calls for one date run one after another, and parts the week already
 * records as added (while what Catch up planned there still stands) are not added again.
 * The routine, the planned day, the week's record and removing the replaced copy are one
 * transaction, so a closed tab or an error leaves all of it or none.
 */
export function addToDay(date: string, additions: GapAddition[], now = new Date()): Promise<string> {
  const run = (adding.get(date) ?? Promise.resolve("")).catch(() => "").then(() => addOnce(date, additions, now));
  adding.set(date, run);
  run.finally(() => adding.get(date) === run && adding.delete(date)).catch(() => undefined);
  return run;
}

/** An add undone for a reason the user can be told (`text`); any other failure gets the generic message. */
export class AddFailed extends Error {
  constructor(message: string, readonly text: string) {
    super(message);
  }
}

/** The add running for each date, so a second one waits for it and then sees what it wrote. */
const adding = new Map<string, Promise<string>>();

async function addOnce(date: string, additions: GapAddition[], now: Date): Promise<string> {
  const items = additions.filter((a) => a.date === date);
  if (items.length === 0) return "Nothing to add.";
  const day = weekdayLabel(date);

  if (date === dayKey(now)) {
    const active = await getActive();
    if (active) {
      const n = await addPlannedSets(items.flatMap((a) => addParts(a).map((p) => ({ ...p, exercise_id: a.exercise_id }))));
      return n > 0 ? `Added ${n} set${n === 1 ? "" : "s"} to your current workout.` : "Already added to your current workout.";
    }
  }

  // Read from history outside the transaction (it uses other tables).
  const reps = new Map(await Promise.all(items.map(async (a) => [a.exercise_id, await lastRepsTarget(a.exercise_id)] as const)));
  let text = "";
  await writeAndQueue([db.planned_days, db.routines, db.routine_exercises, db.catch_up_weeks, db.meta], async () => {
    // Read inside the transaction, so a second add sees what the first one wrote.
    const planned = await getDay(date);
    if (planned && planned.status !== "planned") {
      text = `${day} already has a finished or skipped workout.`;
      return [];
    }
    const week = weekOf(date, (await getSettings()).weekStart);
    const data = (await db.catch_up_weeks.get(week))?.data;
    const done = new Set(planned && addedStands(data, [planned], date) ? data!.done : []);
    const todo = items
      .map((a) => ({ ...a, parts: addParts(a).filter((p) => !done.has(p.key)) }))
      .map((a) => ({ ...a, sets: a.parts.reduce((n, p) => n + p.sets, 0) }))
      .filter((a) => a.sets > 0);
    if (todo.length === 0) {
      text = `Already added to ${day}.`;
      return [];
    }
    const list = todo.map((a) => ({ exercise_id: a.exercise_id, target_sets: a.sets, target_reps: reps.get(a.exercise_id)! }));
    const keys = todo.flatMap((a) => a.parts.map((p) => p.key));
    const base = planned?.routine_id ? await getRoutine(planned.routine_id) : undefined;
    const id = await createRoutine(
      base
        ? {
            name: isCatchUpRoutine(base.name) ? base.name : `${base.name}${CATCH_UP_SUFFIX}`,
            source: "ai",
            favorite: false,
            // An exercise already in the routine gets the extra sets; the rest are added.
            exercises: copyExercises(base.exercises, list),
          }
        : { name: CATCH_UP_NAME, source: "ai", favorite: false, exercises: list },
    );
    // A day that has passed is never planned: the routine just made is undone with the rest.
    if (!(await planDay(date, id, now))) throw new AddFailed("Day not planned", "That day has passed.");
    await recordAdded(date, id, list, base ?? null, keys);
    // A record that could not be written (the week's row would be too big) undoes the add.
    if ((await db.catch_up_weeks.get(week))?.data.added[date]?.routine_id !== id) throw new AddFailed("Catch up record not saved", "This week's Catch up record is full.");
    // A second add on the same day replaces the earlier catch-up copy instead of leaving it behind.
    if (base && isCatchUpRoutine(base.name) && base.source === "ai" && (await db.planned_days.filter((d) => d.routine_id === base.id).count()) === 0) await deleteRoutine(base.id);
    text = base ? `Added to ${base.name.replace(CATCH_UP_SUFFIX, "")} on ${day}.` : `Planned a catch-up workout on ${day}.`;
    // Each helper above queued its own uploads in this transaction.
    return [];
  });
  return text;
}

/**
 * The plan by training day, with a one-tap add per day (or all days). The plan is
 * saved with the week at the first add or picked swap (lib/catchUpWeek.ts), so adding
 * never reshuffles the other days and it stays the same after a reload or on another
 * device. `fresh`: the plan is not the saved one (none yet, or nothing left of it),
 * so the first add or pick saves it in place of the old one.
 */
function CatchUpPlan({ plan, fresh, reconciled, swaps, savedDone, week, onAdding, get }: {
  plan: CatchUpPlanData;
  fresh: boolean;
  /** The saved plan was brought up to date (reconcilePlan), so the first add or pick saves it as it is now. */
  reconciled: boolean;
  /** Exercises picked on the Exercises tab to replace a suggestion. */
  swaps: Swaps;
  /** Whether a part is marked added in the saved week (and that day still stands). */
  savedDone: (key: string) => boolean;
  week: string;
  /** Told when an add starts and when it is done. */
  onAdding: (adding: boolean) => void;
  get: (id: string) => Exercise | undefined;
}) {
  const nameOf = (id: string) => get(id)?.name ?? id;
  // The plan as shown when an add starts, kept while the add is saved (and for a fresh plan until the
  // saved one arrives), so an add never reshuffles it.
  const [frozen, setFrozen] = useState<CatchUpPlanData | null>(null);
  // Parts added in this visit; the saved ones come with the week.
  const [done, setDone] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  // Days are closed until tapped; the open ones are remembered for the trip to the Exercises tab and back.
  // Read on the first render (this only renders in the browser), so restored scroll finds them open.
  const [open, setOpen] = useState(loadOpenDays);
  function toggle(date: string) {
    const next = open.includes(date) ? open.filter((d) => d !== date) : [...open, date];
    setOpen(next);
    saveOpenDays(next);
  }
  // Back from picking a swap, the Progress tab opens where it was left instead of at the top.
  // Back without a pick, the plan stashed for it is dropped (the pick saves it otherwise).
  useEffect(() => {
    restoreScroll();
    clearPlanStash();
  }, []);

  const base = fresh || busy ? (frozen ?? plan) : plan;
  // A swap can change an exercise's kind, so compound ones are put first again after it.
  const shown = { ...base, additions: bigFirst(applySwaps(base.additions, swaps), get) };
  const todayKey = dayKey(new Date());
  // What a workout in progress already holds counts as added, also after leaving and coming back.
  const active = useLiveQuery(getActive, []);
  const partDone = (p: AddPart) => done.has(p.key) || savedDone(p.key) || (!!active && isAdded(active, p.key));
  const isDone = (a: GapAddition) => addParts(a).every(partDone);
  /** What is still to add of an entry: all of it, or the sets a swap added to an exercise already given. */
  const pending = (a: GapAddition): GapAddition => {
    const parts = addParts(a).filter((p) => !partDone(p));
    return { ...a, parts, sets: parts.reduce((n, p) => n + p.sets, 0) };
  };
  const groups = shown.trainingDays.map((date) => ({ date, items: shown.additions.filter((a) => a.date === date) })).filter((g) => g.items.length > 0);
  const left = (g: { items: GapAddition[] }) => g.items.filter((a) => !isDone(a));
  const sets = shown.additions.reduce((n, a) => n + a.sets, 0);

  /** Adds the given exercises, one day at a time. The plan is frozen while each add is saved. */
  async function add(batches: { date: string; items: GapAddition[] }[]) {
    // A second tap before the buttons re-render as busy does nothing.
    if (running.current) return;
    running.current = true;
    setFrozen(base);
    onAdding(true);
    setBusy(true);
    try {
      // The suggestions are saved first, so they stay put from here on.
      await savePlan(week, base, fresh, reconciled).catch(() => undefined);
      for (const { date, items } of batches) {
        try {
          // What goes into a workout in progress is remembered on it, so removing it there frees it again.
          const live = date === dayKey(new Date()) && !!(await getActive());
          // addToDay marks the parts added in the week, in the same write as the add.
          const text = await addToDay(date, items);
          if (!live) setDone((d) => new Set([...d, ...items.flatMap((a) => addParts(a).map((p) => p.key))]));
          setMsg((m) => ({ ...m, [date]: text }));
        } catch (e) {
          setMsg((m) => ({ ...m, [date]: e instanceof AddFailed ? e.text : "Could not add these. Try again." }));
        }
      }
    } finally {
      running.current = false;
      setBusy(false);
      onAdding(false);
    }
  }

  const todo = groups.filter((g) => left(g).length > 0);

  return (
    <div>
      {groups.length > 0 ? (
        <>
          <p className="text-xs text-muted mb-2">
            {sets} set{sets === 1 ? "" : "s"} over {groups.length} day{groups.length === 1 ? "" : "s"}
          </p>
          <ul className="space-y-2.5" aria-label="Catch-up plan">
            {groups.map((g, i) => {
              const wd = weekdayLabel(g.date);
              const total = g.items.reduce((n, a) => n + a.sets, 0);
              const rest = left(g);
              const expanded = open.includes(g.date);
              return (
                <li key={g.date} aria-label={wd} className="rounded-2xl bg-surface-2 p-3">
                  <div className="flex items-center gap-3">
                    <button type="button" className="flex min-h-11 flex-1 min-w-0 items-center gap-3 text-left" aria-expanded={expanded} onClick={() => toggle(g.date)}>
                      <span
                        aria-hidden="true"
                        className={`size-10 shrink-0 rounded-full bg-accent text-accent-ink grid place-items-center text-sm font-bold ${g.date === todayKey ? "ring-2 ring-accent ring-offset-2 ring-offset-surface-2" : ""}`}
                      >
                        {wd.charAt(0)}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-semibold">{wd}</span>
                        <span className="block text-xs text-muted">
                          {total} set{total === 1 ? "" : "s"} · {g.items.length} exercise{g.items.length === 1 ? "" : "s"}
                        </span>
                      </span>
                      <svg viewBox="0 0 24 24" className={`size-[18px] shrink-0 text-muted transition-transform ${expanded ? "" : "-rotate-90"}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                    {rest.length === 0 ? (
                      <span className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-surface border border-border px-3 py-2 text-sm font-semibold">
                        <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M5 12l5 5L20 7" />
                        </svg>
                        Added
                      </span>
                    ) : (
                      <button className="btn-primary shrink-0 min-h-11 px-3.5 py-2 text-sm" disabled={busy} aria-label={i === 0 ? "Add to next workout" : `Add to ${wd}`} onClick={() => add([{ date: g.date, items: rest.map(pending) }])}>
                        Add
                      </button>
                    )}
                  </div>
                  {expanded && (
                    <ul className="mt-2.5 space-y-1.5">
                      {g.items.map((a) => (
                        <li key={a.exercise_id} className="flex items-center gap-2.5 rounded-xl bg-surface px-2.5 py-2">
                          <span aria-hidden="true" className="size-8 shrink-0 rounded-[10px] bg-surface-2 grid place-items-center text-muted">
                            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                              <path d="M6 6v12M18 6v12M3 9v6M21 9v6M6 12h12" />
                            </svg>
                          </span>
                          <div className="flex-1 min-w-0">
                            <Link href={`/exercises/${a.exercise_id}`} className="block text-[13px] font-semibold leading-tight">
                              {nameOf(a.exercise_id)}
                            </Link>
                            <p className="text-xs text-muted leading-snug tabular-nums">
                              {a.in_routine ? "+" : ""}
                              {a.sets} set{a.sets === 1 ? "" : "s"} · {(a.orig ? [a.muscle] : [a.muscle, ...a.also]).join(", ")}
                            </p>
                          </div>
                          {!addParts(a).some(partDone) && (
                            <Link
                              href={`/exercises?m=${encodeURIComponent(a.muscle)}&swap=${encodeURIComponent(swapKey(a.date, a.orig ?? a.exercise_id))}&week=${week}&back=/progress`}
                              className="shrink-0 size-11 -mx-1.5 grid place-items-center rounded-full text-muted"
                              aria-label={`Swap ${nameOf(a.exercise_id)}`}
                              onClick={() => {
                                rememberScroll();
                                // Kept for this tab only: the plan is saved with the pick, never by just looking.
                                stashPlan(week, base, fresh, reconciled);
                              }}
                            >
                              <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M7 7h13l-3-3M17 17H4l3 3" />
                              </svg>
                            </Link>
                          )}
                          {/* A 44px tap target around a 32px circle; the margins keep the row's layout and leave the swap button its own 44px. */}
                          <button
                            className="shrink-0 size-11 -my-1.5 -ml-1 -mr-1.5 grid place-items-center rounded-full transition active:scale-[0.98] disabled:opacity-50"
                            disabled={busy || isDone(a)}
                            aria-label={isDone(a) ? `${nameOf(a.exercise_id)} added` : `Add ${nameOf(a.exercise_id)} to ${wd}`}
                            onClick={() => add([{ date: g.date, items: [pending(a)] }])}
                          >
                            <span className="size-8 rounded-full bg-surface-2 border border-border grid place-items-center">
                              <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d={isDone(a) ? "M5 12l5 5L20 7" : "M12 5v14M5 12h14"} />
                              </svg>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {msg[g.date] && (
                    <p role="status" className="text-xs text-muted mt-2">
                      {msg[g.date]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {groups.length > 1 && todo.length > 0 && (
            <button className="btn-primary w-full py-2.5 text-sm mt-3" disabled={busy} onClick={() => add(todo.map((g) => ({ date: g.date, items: left(g).map(pending) })))}>
              Add all to my week
            </button>
          )}
        </>
      ) : null}
    </div>
  );
}
