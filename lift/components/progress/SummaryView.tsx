"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { TrophyIcon } from "@/components/HistoryList";
import { MuscleThumb, RoleMap } from "@/components/MuscleIcon";
import { useCatalogue } from "@/lib/catalogue";
import { allTargets, useGoals } from "@/lib/goals";
import { fmtSets } from "@/lib/muscleCredit";
import type { MuscleTotal } from "@/lib/muscleSplit";
import type { MuscleGroup } from "@/lib/muscles";
import { dayKey, type WorkoutLite } from "@/lib/progress";
import { useSettings } from "@/lib/settings";
import { addDays, formatDuration } from "@/lib/stats";
import {
  defaultPeriod,
  firstWorkout,
  monthMuscles,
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
import { markSeen } from "./SummaryCard";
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
  onPast,
}: {
  workouts: SummaryWorkout[];
  weekStart: WeekStart;
  kind: SummaryKind;
  start: Date;
  now: Date;
  onMove: (start: Date) => void;
  onPast: () => void;
}) {
  const { get, loading } = useCatalogue();
  const { unit } = useSettings();
  const goals = useGoals();
  const targets = useMemo(() => allTargets(goals), [goals]);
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
      month: kind === "month" ? monthMuscles(workouts, from, weekStart, get, targets, now) : null,
    };
  }, [workouts, kind, startTime, now, weekStart, get, targets]);

  // Opening the newest weekly summary clears "New" on the Progress card.
  const newest = kind === "week" && startTime === defaultPeriod("week", workouts, weekStart, now).getTime();
  useEffect(() => {
    if (newest) void markSeen(new Date(startTime));
  }, [newest, startTime]);

  const first = firstWorkout(workouts);
  const hasPrev = !!first && startTime > periodStart(kind, first, weekStart).getTime();
  const { change } = s;
  const primary = s.muscles.filter((m) => m.primary);
  const secondary = s.muscles.filter((m) => !m.primary);
  // Weekly only: sets against each muscle's weekly target. The month keeps plain bars.
  const goalsOf = s.week && new Map([...s.week.missed, ...s.week.hit].map((m) => [m.muscle, m]));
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
          <h1 className="truncate text-lg font-bold tracking-tight">{kind === "week" ? "Weekly summary" : "Monthly summary"}</h1>
          <button type="button" className="min-h-11 shrink-0 text-sm" onClick={onPast}>
            <span className="block rounded-full border border-border px-3 py-1.5">Past</span>
          </button>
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
        !loading && (
          <>
            <section className="card px-3 py-2" aria-label="Totals">
              <div className="grid grid-cols-3 gap-2 text-center">
                <Stat value={String(change.sessions.current)} label={change.sessions.current === 1 ? "workout" : "workouts"} diff={change.sessions.diff} fmt={String} compare={!change.first} />
                <Stat value={formatDuration(change.duration.current)} label="time" diff={change.duration.diff} fmt={formatDuration} compare={!change.first} />
                <Stat value={big(change.volume.current, unit)} label={unit} diff={change.volume.diff} fmt={(n) => big(n, unit)} compare={!change.first} />
              </div>
              {!change.first && <p className="mt-0.5 text-center text-[11px] text-muted">{change.caption}</p>}
            </section>

            <RoleMap primary={primary.map((m) => m.muscle)} secondary={secondary.map((m) => m.muscle)} />

            {s.wins.length > 0 && (
              <Section key={`wins-${startTime}`} title={kind === "week" ? "Wins" : "Biggest wins"}>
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

            {s.week && (
              // A week still running has not missed anything yet.
              <Section key={`week-${startTime}`} title={s.week.missed.length === 0 ? "Every muscle hit" : s.current ? "Still to do" : "Missed"}>
                <Rows limit={3}>
                  {s.week.missed.map((m) => (
                    <TargetRow key={m.muscle} muscle={m.muscle} done={m.done} target={m.target} note={s.current ? "" : m.streak === 1 ? "1st week" : `${m.streak} weeks in a row`} />
                  ))}
                </Rows>
                {s.week.hit.length > 0 && <MusclesHit rows={s.week.hit} divider={s.week.missed.length > 0} />}
              </Section>
            )}

            {s.month && (
              <Section key={`month-${startTime}`} title="Muscle targets">
                <p className="-mt-1 text-[11px] text-muted">{s.month.weeks ? "Average sets a week" : "Shows after the first full week of the month."}</p>
                <Rows limit={4}>
                  {s.month.rows.map((m) => (
                    <TargetRow key={m.muscle} muscle={m.muscle} done={m.avg} target={m.target} note={`Hit ${m.hit} of ${count(s.month!.weeks, "week")}`} />
                  ))}
                </Rows>
              </Section>
            )}

            <StalledSection workouts={workouts} weekStart={weekStart} at={s.current ? now : s.end} now={now} />

            {primary.length > 0 && <MuscleBars title="Primary" rows={primary} unit={unit} goals={goalsOf} />}
            {secondary.length > 0 && <MuscleBars title="Secondary" rows={secondary} unit={unit} goals={goalsOf} />}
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

function Stat({ value, label, diff, fmt, compare }: { value: string; label: string; diff: number; fmt: (n: number) => string; compare: boolean }) {
  const by = fmt(Math.abs(diff));
  return (
    <div>
      <p className="whitespace-nowrap text-lg font-bold leading-tight">{value}</p>
      <p className="text-[11px] text-muted">
        {label} {compare && <span className="whitespace-nowrap font-semibold text-text">{by === fmt(0) ? "same" : `${diff > 0 ? "▲" : "▼"} ${by}`}</span>}
      </p>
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

/** One muscle: its picture, a block per target set (filled when done) and "6 of 11". */
function TargetRow({ muscle, done, target, note = "" }: { muscle: string; done: number; target: number; note?: string }) {
  return (
    <div className="flex items-center gap-2.5 py-1.5" data-testid="target-row">
      <MuscleThumb muscle={muscle as MuscleGroup} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-sm font-semibold">{muscle}</p>
          {note && <p className="shrink-0 text-[11px] text-muted">{note}</p>}
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <span className={`grid flex-1 ${target > 16 ? "gap-px" : "gap-[3px]"}`} style={{ gridTemplateColumns: `repeat(${target}, minmax(0, 1fr))` }} aria-hidden>
            {Array.from({ length: target }, (_, i) => (
              <span key={i} className={`h-2 rounded-[3px] ${i < Math.floor(done) ? "bg-accent" : "border border-dashed border-muted"}`} />
            ))}
          </span>
          <p className="shrink-0 text-xs font-bold">{setsDone(done)} of {target}</p>
        </div>
      </div>
    </div>
  );
}

function MusclesHit({ rows, divider }: { rows: { muscle: string; done: number; target: number }[]; divider: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={divider ? "mt-2 border-t border-border" : ""}>
      <button type="button" className={`${open ? "" : "-mb-2"} flex min-h-11 w-full items-center gap-3 text-left`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex-1 text-sm font-bold">Muscles Hit</span>
        <span className="text-xs text-muted">{rows.length}</span>
        <Chevron to={open ? "up" : "down"} className="size-4 text-muted" />
      </button>
      {open && (
        <div className="divide-y divide-border">
          {rows.map((m) => (
            <TargetRow key={m.muscle} muscle={m.muscle} done={m.done} target={m.target} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Volume and sets per muscle; the longest bar of each kind is the most in the list. With weekly goals, sets fill a track the length of the target. */
function MuscleBars({ title, rows, unit, goals }: { title: "Primary" | "Secondary"; rows: MuscleTotal[]; unit: Unit; goals: Map<string, { done: number; target: number }> | null }) {
  const mostKg = Math.max(...rows.map((r) => r.volume));
  const mostSets = Math.max(...rows.map((r) => r.sets));
  const bar = (share: number, color: string, label: React.ReactNode) => (
    <div className="mt-[3px] flex items-center gap-2">
      <span className={`h-2 rounded-[3px] ${color}`} style={{ width: `${share * 68}%` }} />
      <span className="whitespace-nowrap text-[11px] leading-tight text-muted">{label}</span>
    </div>
  );
  const setsBar = (r: MuscleTotal) => {
    const g = goals?.get(r.muscle);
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
    <Section title={<>{title} <span className="text-muted">muscles</span></>}>
      {rows.map((r) => (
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
    </Section>
  );
}
