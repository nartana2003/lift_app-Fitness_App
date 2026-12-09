"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { startWorkout } from "@/lib/workout";
import { HistoryList } from "@/components/HistoryList";
import { startRoutine } from "@/components/routines/RoutineList";
import { listRoutines } from "@/lib/routines";
import { isCatchUpRoutine } from "@/lib/catchUp";
import { WeekStrip } from "@/components/planner/WeekStrip";
import { db } from "@/lib/offline/db";
import { workoutsBetween } from "@/lib/history";
import { dayKey, getDay } from "@/lib/planner";
import { addDays, delta, formatDuration, startOfWeek } from "@/lib/stats";
import { useSettings } from "@/lib/settings";
import { dispNum } from "@/lib/units";

const seconds = (w: { started_at: string; ended_at: string | null }) => (Date.parse(w.ended_at!) - Date.parse(w.started_at)) / 1000;

export default function Home() {
  const router = useRouter();
  const { unit, weekStart } = useSettings();
  // undefined while loading, null when no workout is running. The floating
  // button waits for the first read, so it never offers Start for a workout
  // that is in progress (a tap there would replace it).
  const active = useLiveQuery(async () => (await db.active.get("active")) ?? null, []);
  const routines = useLiveQuery(listRoutines, [], []).filter((r) => (r.kind ?? "routine") === "routine");
  // Catch-up copies belong to their planned day, so the chooser leaves them out.
  const startable = routines.filter((r) => !isCatchUpRoutine(r.name));
  const [choosing, setChoosing] = useState(false);
  // Set from the tap until /workout opens. Starting writes the active workout
  // before the route changes, so without this the button flips to "Resume
  // workout" mid-start and a second tap starts again or lands on the link.
  const [starting, setStarting] = useState(false);
  const resume = !!active && !starting;
  async function start(begin: () => Promise<boolean>) {
    if (starting) return;
    setStarting(true);
    let ok = false;
    try {
      ok = await begin();
    } finally {
      if (!ok) setStarting(false);
    }
    if (ok) router.push("/workout");
  }
  const startEmpty = async () => {
    await startWorkout();
    return true;
  };
  useEffect(() => {
    if (!choosing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setChoosing(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choosing]);
  const week = useLiveQuery(() => {
    const from = startOfWeek(new Date(), weekStart);
    return workoutsBetween(from, addDays(from, 7));
  }, [weekStart]);
  const prev = useLiveQuery(() => {
    const from = startOfWeek(new Date(), weekStart);
    return workoutsBetween(addDays(from, -7), from);
  }, [weekStart]);
  const today = dayKey(new Date());
  // The routine planned for today on the This Week strip, if any.
  const plannedId = useLiveQuery(async () => {
    const row = await getDay(today);
    return row && row.status === "planned" ? row.routine_id : null;
  }, [today]);
  const planned = routines.find((r) => r.id === plannedId) ?? null;

  const sessions = week?.length ?? 0;
  const duration = week?.reduce((a, w) => a + seconds(w), 0) ?? 0;
  const volume = week?.reduce((a, w) => a + w.volume, 0) ?? 0;
  const dSessions = delta(sessions, prev?.length ?? 0).diff;
  const dDuration = delta(duration, prev?.reduce((a, w) => a + seconds(w), 0) ?? 0).diff;
  const dVolume = delta(volume, prev?.reduce((a, w) => a + w.volume, 0) ?? 0).diff;

  return (
    <>
      <section className="mt-4">
        <h2 className="text-lg font-bold mb-2">Weekly Snapshot</h2>
        <div className="card p-4 grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-2xl font-bold">{sessions}</p>
            <p className="text-xs text-muted">workouts</p>
            <Change diff={dSessions} text={String(Math.abs(dSessions))} />
          </div>
          <div>
            <p className="text-2xl font-bold">{formatDuration(duration)}</p>
            <p className="text-xs text-muted">time</p>
            <Change diff={dDuration} text={formatDuration(Math.abs(dDuration))} />
          </div>
          <div>
            <p className="text-2xl font-bold">{Math.round(dispNum(volume, unit)).toLocaleString()}</p>
            <p className="text-xs text-muted">{unit} volume</p>
            <Change diff={dVolume} text={Math.round(dispNum(Math.abs(dVolume), unit)).toLocaleString()} />
          </div>
        </div>
      </section>

      {choosing && !resume && <button type="button" aria-label="Close start menu" tabIndex={-1} className="fixed inset-0 z-30 cursor-default bg-black/40" onClick={() => setChoosing(false)} />}

      {/* Floating action button above the tab bar, like Lyfta. Extras stack above it. */}
      <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-1/2 z-30 flex w-full max-w-lg -translate-x-1/2 flex-col-reverse items-end gap-2 px-4 pointer-events-none [&>*]:pointer-events-auto">
        {active === undefined ? null : resume ? (
          <Link href="/workout" className="btn-primary rounded-full px-6 py-4 text-base shadow-lg">
            <PlayIcon />
            Resume workout
          </Link>
        ) : (
          <>
            <button
              className={`btn-primary max-w-full rounded-full px-6 text-base shadow-lg ${planned ? "py-2.5" : "py-4"}`}
              aria-label={planned ? `Start workout ${planned.name}` : undefined}
              aria-expanded={choosing}
              disabled={starting}
              onClick={() => {
                if (planned) return start(() => startRoutine(planned));
                if (startable.length > 0) return setChoosing(!choosing);
                return start(startEmpty);
              }}
            >
              <PlayIcon />
              {planned ? (
                <span className="flex min-w-0 flex-col items-start text-left leading-tight">
                  <span className="font-semibold">Start workout</span>
                  <span className="max-w-56 truncate text-sm font-medium opacity-70">{planned.name}</span>
                </span>
              ) : (
                "Start Workout"
              )}
            </button>
            {choosing && (
              <div className="card max-h-[60vh] w-full overflow-y-auto shadow-lg" role="group" aria-label="Start from">
                <button
                  className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left"
                  disabled={starting}
                  onClick={() => start(startEmpty)}
                >
                  <span className="grid size-[34px] flex-none place-items-center rounded-full bg-accent text-accent-ink">
                    <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </span>
                  <span className="min-w-0 text-[15px] font-medium">
                    Empty workout
                    <span className="block text-xs font-normal text-muted">Add exercises as you go</span>
                  </span>
                </button>
                <p className="border-t border-border px-4 pb-1.5 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted">Start a routine</p>
                {startable.map((r) => (
                  <button
                    key={r.id}
                    className="flex min-h-[52px] w-full items-center gap-3 border-t border-border px-4 py-2 text-left"
                    disabled={starting}
                    onClick={() => start(() => startRoutine(r))}
                  >
                    <span className="min-w-0 flex-1 text-[15px] font-medium">
                      <span className="block truncate">{r.name}</span>
                      <span className="block text-xs font-normal text-muted">
                        {r.exercises.length} {r.exercises.length === 1 ? "exercise" : "exercises"}
                      </span>
                    </span>
                    <svg viewBox="0 0 24 24" className="size-[18px] flex-none text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <WeekStrip />

      <HistoryList />

      {/* Keeps the last history row clear of the floating button. */}
      <div className="h-20" aria-hidden />
    </>
  );
}

function PlayIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4.5v15a.8.8 0 0 0 1.2.7l12-7.5a.8.8 0 0 0 0-1.4l-12-7.5A.8.8 0 0 0 7 4.5Z" />
    </svg>
  );
}

/** Change against last week: an arrow plus the size of the change; a dash when unchanged. */
function Change({ diff, text }: { diff: number; text: string }) {
  const pill = "inline-flex items-center gap-1 rounded-full bg-border/60 px-2.5 py-0.5 text-xs font-medium mt-1.5";
  if (diff === 0) {
    return (
      <p className={`${pill} text-muted`} aria-label="No change from last week">
        -
      </p>
    );
  }
  const up = diff > 0;
  return (
    <p className={pill} aria-label={`${up ? "Up" : "Down"} ${text} from last week`}>
      <svg viewBox="0 0 24 24" className="size-3" fill="currentColor" aria-hidden>
        <path d={up ? "M12 5l8 14H4z" : "M12 19L4 5h16z"} />
      </svg>
      {text}
    </p>
  );
}
