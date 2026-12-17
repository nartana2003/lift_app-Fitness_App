"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
import type { Exercise } from "@/lib/exercises";
import { usePreferred } from "@/lib/favorites";
import { allTargets, useGoals } from "@/lib/goals";
import { addDays, addMonths, daysLeftInWeek, goalProgress, monthTargets, startOfMonth, startOfWeek, type GoalProgress } from "@/lib/stats";
import { periodStats, type WorkoutLite } from "@/lib/progress";
import { useSettings } from "@/lib/settings";
import { getEquipment } from "@/lib/equipment";
import { MUSCLE_GROUPS, type MuscleGroup } from "@/lib/muscles";
import { fmtSets } from "@/lib/muscleCredit";
import { db } from "@/lib/offline/db";
import { dayKey, getDay, planDay, weekDays } from "@/lib/planner";
import { createRoutine, deleteRoutine, getRoutine, lastRepsTarget, listRoutines } from "@/lib/routines";
import { bigFirst, CATCH_UP_ADDED_KEY, CATCH_UP_NAME, CATCH_UP_SUFFIX, historyCounts, isCatchUpRoutine, loggedByDay, planCatchUp, sessionsThisWeek, usedByDay, type CatchUpAdded, type CatchUpPlan as CatchUpPlanData } from "@/lib/catchUp";
import { addPlannedSets, getActive, isAdded } from "@/lib/workout";
import { addParts, applySwaps, loadOpenDays, loadSwaps, rememberScroll, restoreScroll, saveOpenDays, swapKey, type AddPart, type Swaps } from "@/lib/catchUpSwaps";
import { EDIT_PILL, InfoHeading } from "./InfoHeading";

/**
 * Done vs target sets per muscle, following the Progress Week/Month toggle. Week adds the
 * projection and a plan for what's behind; Month shows the month's sets against a scaled target.
 */
export function WeeklyGoalsCard({ workouts, mode = "week" }: { workouts: WorkoutLite[]; mode?: "week" | "month" }) {
  const month = mode === "month";
  const goals = useGoals();
  const { weekStart } = useSettings();
  const { get, exercises } = useCatalogue();
  // Each of these is undefined until it has loaded; the plan waits so it never shows a first guess that then changes.
  const preferred = usePreferred();
  const equipment = useLiveQuery(getEquipment, []);
  const routines = useLiveQuery(() => listRoutines(), []);
  const from = dayKey(startOfWeek(new Date(), weekStart));
  const planned = useLiveQuery(() => db.planned_days.where("date").between(from, dayKey(addDays(new Date(from + "T00:00:00"), 6)), true, true).toArray(), [from]);
  // Set once an add starts: the frozen plan then stays (with its Added ticks) until the card is next opened.
  const [adding, setAdding] = useState(false);
  // Whether a workout is in progress, and what Catch up already added on each day.
  const inProgress = useLiveQuery(async () => !!(await getActive()), []);
  const addedRecord = useLiveQuery(async () => ((await db.meta.get(CATCH_UP_ADDED_KEY))?.value ?? {}) as CatchUpAdded, []);
  const ready = !!preferred && !!equipment && !!routines && !!planned && inProgress !== undefined && !!addedRecord;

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
    used: usedByDay(addedRecord ?? {}, planned ?? []),
  });

  // Nothing planned or done and no workout this week: there is no week to fit sets into yet.
  const emptyWeek = ready && sessionsDone === 0 && !planned.some((p) => p.status === "planned" || p.status === "done");

  // Sets still to come this week: what the planned routines cover plus the catch-up additions.
  const projected = new Map<string, number>();
  if (plan && ready && !plan.noSessionsLeft && !emptyWeek) {
    for (const c of plan.covered) projected.set(c.muscle, (projected.get(c.muscle) ?? 0) + c.sets);
    for (const a of plan.additions) projected.set(a.muscle, (projected.get(a.muscle) ?? 0) + a.sets);
  }

  return (
    <section className="card p-4">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <GoalsInfo month={month} />
          <p className="text-xs text-muted">
            {met} of {rows.length} muscles met
            {!month && ` · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left this week`}
          </p>
        </div>
        <Link href="/profile" className={EDIT_PILL} aria-label={month ? "Edit monthly goals" : "Edit weekly goals"}>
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

      <ul className="space-y-2">
        {rows.map((r) => (
          <GoalRow key={r.muscle} row={r} focus={goals.focusMuscles.includes(r.muscle as never)} projected={projected.get(r.muscle) ?? 0} />
        ))}
      </ul>

      {focusFirst.length === 0 && <p className="text-xs text-muted mt-4">All {month ? "monthly" : "weekly"} targets are met.</p>}
      {plan && focusFirst.length > 0 && (emptyWeek || !(ready && !plan.noSessionsLeft && plan.additions.length === 0 && !adding)) && (
        <>
          <h3 className="font-semibold mt-5 mb-1">Catch up</h3>
          {!ready ? null : plan.noSessionsLeft && plan.sessionsReached ? (
            <p className="text-xs text-muted">
              You have done your {goals.sessionsPerWeek} session{goals.sessionsPerWeek === 1 ? "" : "s"} this week, so no more are added.
            </p>
          ) : plan.noSessionsLeft ? (
            <p className="text-xs text-muted">No training days are left this week to add sets to.</p>
          ) : emptyWeek ? (
            <Link href="/" className="inline-flex min-h-11 items-center text-xs text-muted underline">
              Plan your week first
            </Link>
          ) : (
            <CatchUpPlan key={plan.trainingDays.join()} plan={plan} week={from} onAdd={() => setAdding(true)} get={get} />
          )}
        </>
      )}
      {plan && ready && !plan.noSessionsLeft && !emptyWeek && plan.unmet.length > 0 && <DidNotFit items={plan.unmet} />}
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

function GoalRow({ row, focus, projected }: { row: GoalProgress; focus: boolean; projected: number }) {
  const target = Math.max(1, row.target);
  const pct = Math.min(100, (row.done / target) * 100);
  // Only the part of the projection that fits under the target is drawn.
  const ahead = Math.min(Math.max(0, projected), Math.max(0, target - row.done));
  const aheadPct = (ahead / target) * 100;
  return (
    <li className="flex items-center gap-2 text-sm">
      <span className="w-28 shrink-0 truncate">
        {row.muscle}
        {focus && <span className="text-muted"> ★</span>}
      </span>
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
      <span className="w-14 text-right text-xs text-muted tabular-nums">
        {fmtSets(row.done)}/{row.target}
      </span>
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
 *   planned on that day instead, so the saved routine itself is never changed;
 * - a free day: a new "Catch up" routine is created and planned on it.
 * New exercises go in the order given (the card puts compound ones first) with target reps from
 * last time, else 8-12; the routine's own exercises keep their order and reps.
 * Days already done, skipped or moved are left alone.
 */
export async function addToDay(date: string, additions: GapAddition[], now = new Date()): Promise<string> {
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

  const planned = await getDay(date);
  if (planned && planned.status !== "planned") return `${day} already has a finished or skipped workout.`;
  const list = await Promise.all(items.map(async (a) => ({ exercise_id: a.exercise_id, target_sets: a.sets, target_reps: await lastRepsTarget(a.exercise_id) })));
  const base = planned?.routine_id ? await getRoutine(planned.routine_id) : undefined;
  if (base) {
    const have = new Set(base.exercises.map((e) => e.exercise_id));
    const more = new Map(list.map((e) => [e.exercise_id, e.target_sets]));
    const id = await createRoutine({
      name: isCatchUpRoutine(base.name) ? base.name : `${base.name}${CATCH_UP_SUFFIX}`,
      source: "ai",
      favorite: false,
      exercises: [
        // An exercise already in the routine gets the extra sets; the rest are added.
        ...base.exercises.map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets + (more.get(e.exercise_id) ?? 0), target_reps: e.target_reps })),
        ...list.filter((e) => !have.has(e.exercise_id)),
      ],
    });
    await planDay(date, id);
    await recordAdded(date, id, list, base.id, now);
    // A second add on the same day replaces the earlier catch-up copy instead of leaving it behind.
    if (isCatchUpRoutine(base.name) && base.source === "ai" && (await db.planned_days.filter((d) => d.routine_id === base.id).count()) === 0) await deleteRoutine(base.id);
    return `Added to ${base.name.replace(CATCH_UP_SUFFIX, "")} on ${day}.`;
  }
  const id = await createRoutine({ name: CATCH_UP_NAME, source: "ai", favorite: false, exercises: list });
  await planDay(date, id);
  await recordAdded(date, id, list, null, now);
  return `Planned a catch-up workout on ${day}.`;
}

/**
 * Remembers the sets Catch up added on a day and the routine now planned there, so a later plan counts
 * them against the day's allowance. Sets recorded for the routine it replaced (`from`) carry over.
 * Days before today are dropped.
 */
async function recordAdded(date: string, routineId: string, list: { target_sets: number }[], from: string | null, now: Date) {
  const today = dayKey(now);
  await db.transaction("rw", db.meta, async () => {
    const rec = ((await db.meta.get(CATCH_UP_ADDED_KEY))?.value ?? {}) as CatchUpAdded;
    const prev = from && rec[date]?.routine_id === from ? rec[date].sets : 0;
    const next: CatchUpAdded = Object.fromEntries(Object.entries(rec).filter(([d]) => d >= today));
    next[date] = { routine_id: routineId, sets: prev + list.reduce((n, e) => n + e.target_sets, 0) };
    await db.meta.put({ key: "catchUpAdded", value: next });
  });
}

/**
 * The plan by training day, with a one-tap add per day (or all days). The plan is
 * frozen at the first add, so adding never reshuffles the other days.
 */
function CatchUpPlan({ plan, week, onAdd, get }: { plan: CatchUpPlanData; week: string; onAdd: () => void; get: (id: string) => Exercise | undefined }) {
  const nameOf = (id: string) => get(id)?.name ?? id;
  const [frozen, setFrozen] = useState<CatchUpPlanData | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Exercises picked on the Exercises tab to replace a suggestion (read after mount: browser storage).
  const [swaps, setSwaps] = useState<Swaps>({});
  useEffect(() => setSwaps(loadSwaps(week)), [week]);
  // Days are closed until tapped; the open ones are remembered for the trip to the Exercises tab and back.
  // Read on the first render (this only renders in the browser), so restored scroll finds them open.
  const [open, setOpen] = useState(loadOpenDays);
  function toggle(date: string) {
    const next = open.includes(date) ? open.filter((d) => d !== date) : [...open, date];
    setOpen(next);
    saveOpenDays(next);
  }
  // Back from picking a swap, the Progress tab opens where it was left instead of at the top.
  useEffect(() => restoreScroll(), []);

  const base = frozen ?? plan;
  // A swap can change an exercise's kind, so compound ones are put first again after it.
  const shown = useMemo(() => ({ ...base, additions: bigFirst(applySwaps(base.additions, swaps), get) }), [base, swaps, get]);
  const todayKey = dayKey(new Date());
  // What a workout in progress already holds counts as added, also after leaving and coming back.
  const active = useLiveQuery(getActive, []);
  const partDone = (p: AddPart) => done.has(p.key) || (!!active && isAdded(active, p.key));
  const isDone = (a: GapAddition) => addParts(a).every(partDone);
  /** What is still to add of an entry: all of it, or the sets a swap added to an exercise already given. */
  const pending = (a: GapAddition): GapAddition => {
    const parts = addParts(a).filter((p) => !partDone(p));
    return { ...a, parts, sets: parts.reduce((n, p) => n + p.sets, 0) };
  };
  const groups = shown.trainingDays.map((date) => ({ date, items: shown.additions.filter((a) => a.date === date) })).filter((g) => g.items.length > 0);
  const left = (g: { items: GapAddition[] }) => g.items.filter((a) => !isDone(a));
  const sets = shown.additions.reduce((n, a) => n + a.sets, 0);

  /** Adds the given exercises, one day at a time. The plan is frozen at the first add. */
  async function add(batches: { date: string; items: GapAddition[] }[]) {
    if (!frozen) setFrozen(plan);
    onAdd();
    setBusy(true);
    try {
      for (const { date, items } of batches) {
        try {
          // What goes into a workout in progress is remembered on it, so removing it there frees it again.
          const live = date === dayKey(new Date()) && !!(await getActive());
          const text = await addToDay(date, items);
          if (!live) setDone((d) => new Set([...d, ...items.flatMap((a) => addParts(a).map((p) => p.key))]));
          setMsg((m) => ({ ...m, [date]: text }));
        } catch {
          setMsg((m) => ({ ...m, [date]: "Could not add these. Try again." }));
        }
      }
    } finally {
      setBusy(false);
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
                              onClick={rememberScroll}
                            >
                              <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M7 7h13l-3-3M17 17H4l3 3" />
                              </svg>
                            </Link>
                          )}
                          <button
                            className="btn-ghost shrink-0 size-8 rounded-full p-0 border border-border"
                            disabled={busy || isDone(a)}
                            aria-label={isDone(a) ? `${nameOf(a.exercise_id)} added` : `Add ${nameOf(a.exercise_id)} to ${wd}`}
                            onClick={() => add([{ date: g.date, items: [pending(a)] }])}
                          >
                            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d={isDone(a) ? "M5 12l5 5L20 7" : "M12 5v14M5 12h14"} />
                            </svg>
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
