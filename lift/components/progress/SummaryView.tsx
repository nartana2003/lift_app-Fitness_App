"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { InfoHeading } from "@/components/goals/InfoHeading";
import { TrophyIcon } from "@/components/HistoryList";
import { MuscleThumb, RoleMap } from "@/components/MuscleIcon";
import { useCatalogue } from "@/lib/catalogue";
import { allTargets, useGoals } from "@/lib/goals";
import { fmtSets } from "@/lib/muscleCredit";
import { isPrimary, usePrimaryMuscles } from "@/lib/muscleRoles";
import type { MuscleTotal } from "@/lib/muscleSplit";
import { MUSCLE_GROUPS, type MuscleGroup } from "@/lib/muscles";
import { dayKey, type WorkoutLite } from "@/lib/progress";
import { useSettings } from "@/lib/settings";
import { addDays, formatDuration, goalProgress, monthTargets } from "@/lib/stats";
import {
  defaultPeriod,
  firstWorkout,
  musclesTrained,
  periodChange,
  periodLabel,
  periodStart,
  periodWins,
  setsDone,
  shiftPeriod,
  weekMuscles,
  type SummaryKind,
  type WeekStart,
  type Win,
} from "@/lib/summary";
import { dispNum, toDisplay, type Unit } from "@/lib/units";
import { markSeen, rememberKind } from "./SummaryCard";
import { Segmented } from "./Segmented";
import { Chevron, Section, count } from "./SummaryParts";
import { StalledSection, type SummaryWorkout } from "./SummaryStalled";

const big = (kg: number, unit: Unit) => Math.round(toDisplay(kg, unit)).toLocaleString("en-GB");

/** One week's or month's summary. Everything is worked out from the workouts on this device. */
export function SummaryView({
  workouts,
  weekStart,
  kind,
  start,
  now,
  onMove,
  onKind,
  onPast,
}: {
  workouts: SummaryWorkout[];
  weekStart: WeekStart;
  kind: SummaryKind;
  start: Date;
  now: Date;
  onMove: (start: Date) => void;
  onKind: (kind: SummaryKind) => void;
  onPast: () => void;
}) {
  const { get, loading } = useCatalogue();
  const { unit } = useSettings();
  const goals = useGoals();
  const targets = useMemo(() => allTargets(goals), [goals]);
  const roles = usePrimaryMuscles();
  // Which muscles the lists show; it stays on when moving between weeks and months.
  const [show, setShow] = useState<Show>("all");
  const startTime = start.getTime();
  const s = useMemo(() => {
    const from = new Date(startTime);
    const end = shiftPeriod(kind, from, 1);
    return {
      end,
      current: now.getTime() < end.getTime(),
      change: periodChange(workouts, kind, from, now),
      wins: periodWins(workouts, from, end),
      muscles: musclesTrained(workouts, from, end, get),
      week: kind === "week" ? weekMuscles(workouts, from, weekStart, get, targets) : null,
    };
  }, [workouts, kind, startTime, now, weekStart, get, targets]);

  // The Progress strip shows whichever of week or month was opened last.
  useEffect(() => rememberKind(kind), [kind]);

  // Opening the newest weekly summary clears "New" on the Progress card.
  const newest = kind === "week" && startTime === defaultPeriod("week", workouts, weekStart, now).getTime();
  useEffect(() => {
    if (newest) void markSeen(new Date(startTime));
  }, [newest, startTime]);

  const first = firstWorkout(workouts);
  const hasPrev = !!first && startTime > periodStart(kind, first, weekStart).getTime();
  const { change } = s;
  // Fixed groups (the primary muscles of the user's routines), the same as the goals card.
  // Every muscle in the same order too, trained or not; the body map shows only the trained ones.
  const all = MUSCLE_GROUPS.map((muscle): MuscleTotal => s.muscles.find((m) => m.muscle === muscle) ?? { muscle, primary: false, sets: 0, volume: 0, exercises: [] });
  const primary = all.filter((m) => isPrimary(roles, m.muscle));
  const secondary = all.filter((m) => !isPrimary(roles, m.muscle));
  const trained = (rows: MuscleTotal[]) => rows.filter((m) => m.sets > 0).map((m) => m.muscle);
  // Sets against each muscle's target: the weekly one, or for a month the weekly one scaled to the month.
  const goalsOf = new Map(
    (s.week ? [...s.week.missed, ...s.week.hit] : goalProgress(Object.fromEntries(s.muscles.map((m) => [m.muscle, m.sets])), monthTargets(targets, start)).filter((m) => m.target > 0)).map((m) => [m.muscle, m]),
  );
  const metCount = [...goalsOf.values()].filter((g) => !short(g)).length;
  // With no targets at all there is nothing to filter by.
  const shown = goalsOf.size > 0 ? show : "all";
  const nameOf = (id: string) => get(id)?.name ?? id;
  const arrow = "grid size-11 shrink-0 place-items-center disabled:opacity-30";
  const ring = "grid size-9 place-items-center rounded-full border border-border";

  return (
    <div className="space-y-2">
      <header>
        <div className="flex items-center justify-between gap-2 py-1.5">
          <Link href="/progress" className="-ml-2.5 grid size-11 shrink-0 place-items-center text-muted" aria-label="Back">
            <Chevron to="left" className="size-6" />
          </Link>
          <h1 className="truncate text-lg font-bold tracking-tight">Summary</h1>
          <button type="button" className="min-h-11 shrink-0 text-sm" onClick={onPast}>
            <span className="block rounded-full border border-border px-3 py-1.5">Past</span>
          </button>
        </div>
        <div className="flex justify-center pb-1">
          <Segmented
            value={kind}
            onChange={onKind}
            options={[
              { value: "week", label: "Week" },
              { value: "month", label: "Month" },
            ]}
          />
        </div>
        <div className="flex items-center justify-between">
          <button type="button" className={`${arrow} -ml-1`} aria-label={`Previous ${kind}`} disabled={!hasPrev} onClick={() => onMove(shiftPeriod(kind, start, -1))}>
            <span className={ring}><Chevron to="left" /></span>
          </button>
          <h2 className="font-bold" aria-live="polite">{periodLabel(kind, start)}</h2>
          <button type="button" className={`${arrow} -mr-1`} aria-label={`Next ${kind}`} disabled={s.current} onClick={() => onMove(shiftPeriod(kind, start, 1))}>
            <span className={ring}><Chevron /></span>
          </button>
        </div>
      </header>

      {kind === "week" && <DayStrip start={start} workouts={workouts} />}

      {change.sessions.current === 0 ? (
        <p className="card p-4 text-sm text-muted">{s.current ? `No workouts yet this ${kind}.` : `No workouts this ${kind}.`}</p>
      ) : (
        // The muscles come from the exercise list, so wait for it instead of showing none.
        !loading && roles !== undefined && (
          <>
            <section className="card py-3 text-center" aria-label="Totals">
              <div className="grid grid-cols-3 divide-x divide-border">
                <Stat value={String(change.sessions.current)} label={change.sessions.current === 1 ? "workout" : "workouts"} diff={change.sessions.diff} fmt={String} compare={!change.first} />
                <Stat value={formatDuration(change.duration.current)} label="time" diff={change.duration.diff} fmt={formatDuration} compare={!change.first} />
                <Stat value={big(change.volume.current, unit)} label={unit} diff={change.volume.diff} fmt={(n) => big(n, unit)} compare={!change.first} />
              </div>
              {!change.first && <p className="mt-1.5 text-[11px] text-muted">{change.caption}</p>}
            </section>

            <RoleMap primary={trained(primary)} secondary={trained(secondary)} />

            {s.wins.length > 0 && (
              <Section key={`wins-${startTime}`} title="Wins">
                <Rows limit={4}>
                  {s.wins.map((w) => (
                    <div key={w.exerciseId} className="flex items-center gap-2.5 py-1.5">
                      {w.record ? <TrophyIcon className="size-4 shrink-0" /> : <UpIcon />}
                      <span className="sr-only">{w.record ? "Record:" : "Up on last time:"}</span>
                      <p className="min-w-0 flex-1 truncate text-sm font-semibold">{nameOf(w.exerciseId)}</p>
                      <p className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[13px] font-semibold tabular-nums text-accent-ink">{winText(w, unit)}</p>
                    </div>
                  ))}
                </Rows>
              </Section>
            )}

            <StalledSection workouts={workouts} weekStart={weekStart} at={s.current ? now : s.end} now={now} />

            {goalsOf.size > 0 && (
              // Small pills in full-height buttons, so they stay easy to tap.
              <div role="group" aria-label="Show muscles" className="-mt-1 mb-1 flex gap-1.5">
                {(
                  [
                    ["all", `All ${all.length}`],
                    ["met", `Met ${metCount}`],
                    ["short", `Not met ${goalsOf.size - metCount}`],
                  ] as const
                ).map(([value, label]) => (
                  <button key={value} type="button" className="min-h-11 min-w-11" aria-pressed={show === value} onClick={() => setShow(value)}>
                    <span className={`block rounded-full border px-2.5 py-1 text-xs font-medium ${show === value ? "border-accent bg-accent text-accent-ink" : "border-border text-muted"}`}>{label}</span>
                  </button>
                ))}
              </div>
            )}
            {shown === "met" && metCount === 0 && <p className="card p-4 text-sm text-muted">No targets met {s.current ? "yet " : ""}this {kind}.</p>}
            {shown === "short" && metCount === goalsOf.size && <p className="card p-4 text-sm text-muted">All targets met this {kind}.</p>}
            <MuscleBars title="Primary" kind={kind} rows={primary} unit={unit} goals={goalsOf} show={shown} />
            <MuscleBars title="Secondary" kind={kind} rows={secondary} unit={unit} goals={goalsOf} show={shown} />
          </>
        )
      )}
    </div>
  );
}

/** Rows with lines between them; past `limit` they wait behind "Show N more". */
function Rows({ limit, children }: { limit: number; children: React.ReactElement[] }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, children.length - limit);
  return (
    <div className="divide-y divide-border">
      {hidden ? children.slice(0, limit) : children}
      {hidden > 0 && (
        <button type="button" className="-mb-2 block min-h-11 w-full text-xs font-semibold" onClick={() => setAll(true)}>
          Show {hidden} more
        </button>
      )}
    </div>
  );
}

/** One total, and how far up or down it is on the period before. */
function Stat({ value, label, diff, fmt, compare }: { value: string; label: string; diff: number; fmt: (n: number) => string; compare: boolean }) {
  const by = fmt(Math.abs(diff));
  return (
    <div>
      <p className="whitespace-nowrap text-xl font-bold leading-tight">{value}</p>
      <p className="text-xs text-muted">{label}</p>
      {compare && <p className="whitespace-nowrap text-xs font-semibold">{by === fmt(0) ? "same" : `${diff > 0 ? "▲" : "▼"} ${by}`}</p>}
    </div>
  );
}

function winText(w: Win, unit: Unit): string {
  if (w.type === "reps") return `+${count(w.by, "rep")}`;
  if (w.type === "volume") return `+${big(w.by, unit)} ${unit} total`;
  return `+${dispNum(w.by, unit)} ${unit}`;
}

/** The week's days, a filled circle for each day with a workout. */
function DayStrip({ start, workouts }: { start: Date; workouts: WorkoutLite[] }) {
  const trained = new Set(workouts.map((w) => dayKey(new Date(w.started_at))));
  return (
    <ul className="grid grid-cols-7 justify-items-center" aria-label="Days trained">
      {Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => {
        const on = trained.has(dayKey(d));
        return (
          <li key={dayName(d, "long")} aria-label={`${dayName(d, "long")}: ${on ? "trained" : "no workout"}`} className="flex flex-col items-center gap-1.5">
            <span className="text-xs text-muted">{dayName(d, "short")}</span>
            <span className={`grid size-9 place-items-center rounded-full ${on ? "bg-accent text-accent-ink" : ""}`}>
              {on ? (
                <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                  <path d="M8 12h8M2.5 10v4M21.5 10v4" />
                  <rect x="4.5" y="7" width="3.5" height="10" rx="1.2" />
                  <rect x="16" y="7" width="3.5" height="10" rx="1.2" />
                </svg>
              ) : (
                <span className="size-[5px] rounded-full bg-muted" />
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
const dayName = (d: Date, weekday: "short" | "long") => d.toLocaleDateString("en-GB", { weekday });

function UpIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

/** A muscle with a target that its sets have not reached. */
const short = (g: { done: number; target: number } | undefined) => !!g && g.done < g.target;

/** The muscle lists' filter: every muscle, or only those with a target that was met or not. */
type Show = "all" | "met" | "short";

/** Volume and sets per muscle; the longest weight bar is the most in the list. Sets fill a track the length of the target. */
function MuscleBars({ title, kind, rows, unit, goals, show }: { title: "Primary" | "Secondary"; kind: SummaryKind; rows: MuscleTotal[]; unit: Unit; goals: Map<string, { done: number; target: number }>; show: Show }) {
  const listed = show === "all" ? rows : rows.filter((r) => goals.has(r.muscle) && short(goals.get(r.muscle)) === (show === "short"));
  if (listed.length === 0) return null;
  // Scaled to the whole list, so a muscle's bar keeps its length when the list is filtered.
  const mostKg = Math.max(...rows.map((r) => r.volume));
  const mostSets = Math.max(...rows.map((r) => r.sets)) || 1;
  const bar = (share: number, color: string, label: React.ReactNode) => (
    <div className="mt-[3px] flex items-center gap-2">
      <span className={`h-2 rounded-[3px] ${color}`} style={{ width: `${share * 68}%` }} />
      <span className="whitespace-nowrap text-[11px] leading-tight text-muted">{label}</span>
    </div>
  );
  const setsBar = (r: MuscleTotal) => {
    const g = goals.get(r.muscle);
    if (!g) return bar(r.sets / mostSets, "bg-[var(--body)]", `${fmtSets(r.sets)} ${r.sets === 1 ? "set" : "sets"}`);
    const met = g.done >= g.target;
    return (
      <div className="mt-[3px] flex items-center gap-2" data-testid="sets-target" data-met={met}>
        <span className="relative h-2 w-[68%] rounded-[3px] bg-surface-2">
          <span className={`absolute inset-y-0 left-0 rounded-[3px] ${met ? "bg-accent" : "bg-muted"}`} style={{ width: `${Math.min(1, g.done / g.target) * 100}%` }} />
        </span>
        <span className={`whitespace-nowrap text-[11px] leading-tight ${met ? "font-bold text-text" : "text-muted"}`}>
          {setsDone(g.done)}/{g.target} sets
        </span>
      </div>
    );
  };
  return (
    <section className="rounded-[14px] border border-border bg-surface p-3">
      <InfoHeading
        title={`${title} muscles`}
        className="font-bold"
        note={`The bars compare the sets you did with your ${kind === "week" ? "weekly" : "monthly"} goal for each muscle. Primary muscles are the main muscles of the exercises in your routines; the rest are secondary. A secondary muscle counts half a set per set.`}
      />
      {listed.map((r) => (
        <div key={r.muscle} className="flex items-center gap-2.5 py-1">
          <MuscleThumb muscle={r.muscle as MuscleGroup} secondary={title === "Secondary"} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold">{r.muscle}</p>
            {/* No weight to show for bodyweight work. */}
            {r.volume > 0 && bar(r.volume / mostKg, title === "Primary" ? "bg-accent" : "bg-muted", `${big(r.volume, unit)} ${unit}`)}
            {setsBar(r)}
          </div>
        </div>
      ))}
    </section>
  );
}
