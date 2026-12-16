"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useCatalogue } from "@/lib/catalogue";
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
import { createRoutine, deleteRoutine, getRoutine, listRoutines } from "@/lib/routines";
import { CATCH_UP_NAME, CATCH_UP_SUFFIX, historyCounts, isCatchUpRoutine, planCatchUp, sessionsThisWeek, type CatchUpPlan as CatchUpPlanData } from "@/lib/catchUp";
import { addExercises, getActive } from "@/lib/workout";
import { applySwaps, loadSwaps, rememberScroll, restoreScroll, swapKey, type Swaps } from "@/lib/catchUpSwaps";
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
  const ready = !!preferred && !!equipment && !!routines && !!planned;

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
    days,
    planned: planned ?? [],
    sessionsPerWeek: goals.sessionsPerWeek,
    sessionsDone,
    routines: new Map((routines ?? []).map((r) => [r.id, r])),
    catalogue: exercises,
    history: historyCounts(workouts),
    favorites: preferred ?? [],
    dislikedIds: goals.dislikedIds,
    equipment: equipment ?? [],
  });

  // Sets still to come this week: what the planned routines cover plus the catch-up additions.
  const projected = new Map<string, number>();
  if (plan && ready && !plan.noSessionsLeft) {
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
      {plan && focusFirst.length > 0 && (
        <>
          <h3 className="font-semibold mt-5 mb-1">Catch up</h3>
          {!ready ? null : plan.noSessionsLeft ? (
            <p className="text-xs text-muted">
              You have done your {goals.sessionsPerWeek} session{goals.sessionsPerWeek === 1 ? "" : "s"} this week, so no more are added.
            </p>
          ) : (
            <>
              <p className="text-xs text-muted mb-2">
                Sets to add on your {plan.trainingDays.length} remaining training day{plan.trainingDays.length === 1 ? "" : "s"}.
              </p>
              <CatchUpPlan key={plan.trainingDays.join()} plan={plan} week={from} nameOf={(id) => get(id)?.name ?? id} />
            </>
          )}
        </>
      )}
    </section>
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

export type GapAddition = { exercise_id: string; muscle: MuscleGroup; date: string; sets: number; reason: string };

const isMuscleName = (m: unknown): m is MuscleGroup => typeof m === "string" && (MUSCLE_GROUPS as readonly string[]).includes(m);

/** Today and the rest of this week as local YYYY-MM-DD keys. */
export function daysLeftKeys(weekStart: 0 | 1, now = new Date()): string[] {
  const today = dayKey(now);
  return weekDays(weekStart, now)
    .map(dayKey)
    .filter((k) => k >= today);
}

const weekdayLabel = (key: string) => new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });

/**
 * Puts one day's additions into a workout, local-first:
 * - today with a workout in progress: appended to it (exercises already in it are skipped);
 * - a day with a planned routine: a copy of that routine plus the additions is
 *   planned on that day instead, so the saved routine itself is never changed;
 * - a free day: a new "Catch up" routine is created and planned on it.
 * Days already done, skipped or moved are left alone.
 */
export async function addToDay(date: string, additions: GapAddition[], now = new Date()): Promise<string> {
  const items = additions.filter((a) => a.date === date);
  if (items.length === 0) return "Nothing to add.";
  const day = weekdayLabel(date);

  if (date === dayKey(now)) {
    const active = await getActive();
    if (active) {
      const have = new Set(active.exercises.map((e) => e.exercise_id));
      const ids = items.map((a) => a.exercise_id).filter((id) => !have.has(id));
      if (ids.length) await addExercises(ids);
      return "Added to your current workout.";
    }
  }

  const planned = await getDay(date);
  if (planned && planned.status !== "planned") return `${day} already has a finished or skipped workout.`;
  const list = items.map((a) => ({ exercise_id: a.exercise_id, target_sets: a.sets }));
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
    // A second add on the same day replaces the earlier catch-up copy instead of leaving it behind.
    if (isCatchUpRoutine(base.name) && base.source === "ai" && (await db.planned_days.filter((d) => d.routine_id === base.id).count()) === 0) await deleteRoutine(base.id);
    return `Added to ${base.name.replace(CATCH_UP_SUFFIX, "")} on ${day}.`;
  }
  const id = await createRoutine({ name: CATCH_UP_NAME, source: "ai", favorite: false, exercises: list });
  await planDay(date, id);
  return `Planned a catch-up workout on ${day}.`;
}

/**
 * The plan by training day, with a one-tap add per day (or all days). The plan is
 * frozen at the first add, so adding never reshuffles the other days.
 */
function CatchUpPlan({ plan, week, nameOf }: { plan: CatchUpPlanData; week: string; nameOf: (id: string) => string }) {
  const [frozen, setFrozen] = useState<CatchUpPlanData | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Exercises picked on the Exercises tab to replace a suggestion (read after mount: browser storage).
  const [swaps, setSwaps] = useState<Swaps>({});
  useEffect(() => setSwaps(loadSwaps(week)), [week]);
  // Back from picking a swap, the Progress tab opens where it was left instead of at the top.
  useEffect(() => restoreScroll(), []);

  const base = frozen ?? plan;
  const shown = useMemo(() => ({ ...base, additions: applySwaps(base.additions, swaps) }), [base, swaps]);
  const todayKey = dayKey(new Date());
  const keyOf = (a: GapAddition) => `${a.date}|${a.exercise_id}`;
  const groups = shown.trainingDays.map((date) => ({ date, items: shown.additions.filter((a) => a.date === date) })).filter((g) => g.items.length > 0);
  const left = (g: { items: GapAddition[] }) => g.items.filter((a) => !done.has(keyOf(a)));

  /** Adds the given exercises, one day at a time. The plan is frozen at the first add. */
  async function add(batches: { date: string; items: GapAddition[] }[]) {
    if (!frozen) setFrozen(plan);
    setBusy(true);
    try {
      for (const { date, items } of batches) {
        try {
          const text = await addToDay(date, items);
          setDone((d) => new Set([...d, ...items.map(keyOf)]));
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
          <ul className="space-y-2.5" aria-label="Catch-up plan">
            {groups.map((g, i) => {
              const wd = weekdayLabel(g.date);
              const total = g.items.reduce((n, a) => n + a.sets, 0);
              const rest = left(g);
              return (
                <li key={g.date} aria-label={wd} className="rounded-2xl bg-surface-2 p-3">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className={`size-10 shrink-0 rounded-full bg-accent text-accent-ink grid place-items-center text-sm font-bold ${g.date === todayKey ? "ring-2 ring-accent ring-offset-2 ring-offset-surface-2" : ""}`}
                    >
                      {wd.charAt(0)}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold">{wd}</p>
                      <p className="text-xs text-muted">
                        {total} set{total === 1 ? "" : "s"}
                      </p>
                    </div>
                    {rest.length === 0 ? (
                      <span className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-surface border border-border px-3 py-2 text-sm font-semibold">
                        <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M5 12l5 5L20 7" />
                        </svg>
                        Added
                      </span>
                    ) : (
                      <button className="btn-primary shrink-0 px-3.5 py-2 text-sm" disabled={busy} aria-label={i === 0 ? "Add to next workout" : `Add to ${wd}`} onClick={() => add([{ date: g.date, items: rest }])}>
                        Add
                      </button>
                    )}
                  </div>
                  <ul className="mt-2.5 space-y-1.5">
                    {g.items.map((a) => (
                      <li key={a.exercise_id} className="flex items-center gap-2.5 rounded-xl border border-border bg-surface px-2.5 py-2">
                        <span aria-hidden="true" className="size-8 shrink-0 rounded-[10px] bg-surface-2 grid place-items-center text-muted">
                          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <path d="M6 6v12M18 6v12M3 9v6M21 9v6M6 12h12" />
                          </svg>
                        </span>
                        <div className="flex-1 min-w-0">
                          <Link href={`/exercises/${a.exercise_id}`} className="block text-[13px] font-semibold leading-tight">
                            {nameOf(a.exercise_id)}
                          </Link>
                          {a.reason && <p className="text-xs text-muted leading-snug">{a.reason}</p>}
                          {!done.has(keyOf(a)) && (
                            <Link
                              href={`/exercises?m=${encodeURIComponent(a.muscle)}&swap=${encodeURIComponent(swapKey(a.date, a.orig ?? a.exercise_id))}&week=${week}&back=/progress`}
                              className="inline-block text-xs font-semibold underline mt-0.5"
                              aria-label={`Swap ${nameOf(a.exercise_id)}`}
                              onClick={rememberScroll}
                            >
                              Swap
                            </Link>
                          )}
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${a.in_routine ? "bg-surface-2 border border-border" : "bg-accent text-accent-ink"}`}
                        >
                          {a.in_routine ? "+" : ""}
                          {a.sets} set{a.sets === 1 ? "" : "s"}
                        </span>
                        <button
                          className="btn-ghost shrink-0 size-8 rounded-full p-0 border border-border"
                          disabled={busy || done.has(keyOf(a))}
                          aria-label={done.has(keyOf(a)) ? `${nameOf(a.exercise_id)} added` : `Add ${nameOf(a.exercise_id)} to ${wd}`}
                          onClick={() => add([{ date: g.date, items: [a] }])}
                        >
                          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d={done.has(keyOf(a)) ? "M5 12l5 5L20 7" : "M12 5v14M5 12h14"} />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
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
            <button className="btn-primary w-full py-2.5 text-sm mt-3" disabled={busy} onClick={() => add(todo.map((g) => ({ date: g.date, items: left(g) })))}>
              Add all to my week
            </button>
          )}
        </>
      ) : shown.covered.length > 0 && shown.unmet.length === 0 ? (
        <p className="text-xs text-muted">Your planned routines already cover your remaining sets.</p>
      ) : (
        <p className="text-xs text-muted">No exercises could be placed this week.</p>
      )}
      {shown.covered.length > 0 && (
        <p aria-label="Already planned" className="mt-3 flex items-center gap-1.5 text-xs text-muted">
          <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12l5 5L20 7" />
          </svg>
          Already planned: {shown.covered.length} {shown.covered.length === 1 ? "muscle is" : "muscles are"} on target.
        </p>
      )}
      {shown.unmet.length > 0 && (
        <NoteBlock title="Could not fit" text="Not enough training days left this week for these." items={shown.unmet} />
      )}
    </div>
  );
}

/** A short note under the plan: a title, one line of why, and a pill per muscle with its sets. */
function NoteBlock({ title, text, items }: { title: string; text: string; items: { muscle: string; sets: number }[] }) {
  return (
    <div className="mt-3 rounded-2xl bg-surface-2 p-3" aria-label={title}>
      <p className="text-sm font-semibold">{title}</p>
      <p className="text-xs text-muted mt-0.5">{text}</p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {items.map((c) => (
          <li key={c.muscle} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-semibold">
            {c.muscle}
            <span className="text-muted font-normal tabular-nums">
              {fmtSets(c.sets)} set{c.sets === 1 ? "" : "s"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
