"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type ActiveExercise } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { exerciseSessions } from "@/lib/history";
import { formatSets, parseRepRange, repeatsLast, suggest, type Suggestion } from "@/lib/overload";
import { prLabel, type AnyPrType } from "@/lib/prs";
import { cardioSummary, fmtDuration, fmtKm, isCardio, isCardioSet, minutesOf } from "@/lib/cardio";
import { highLoadMuscle, type MuscleLoad } from "@/lib/trainingLoad";
import { PLATEAU_APPLIED_KEY, activeLighterWeek, lighterWeekSuggestion, usualSession } from "@/lib/lighterWeek";
import { FATIGUE_ADVICE, detectPlateau, type Plateau } from "@/lib/plateau";
import { PLATEAU_DISMISSED_KEY, fixInProgress, repTargetFor, workoutShowsStall } from "@/lib/stallRule";
import { listRoutines } from "@/lib/routines";
import { restTimer } from "@/lib/restTimer";
import {
  addSet,
  getRestSec,
  removeExercise,
  removeSet,
  setRestSec,
  startStopwatch,
  stopStopwatch,
  swapExercise,
  toggleSetDone,
  updateSet,
} from "@/lib/workout";
import { ExerciseDemo } from "../ExerciseDemo";
import { SwapSheet } from "./SwapSheet";
import { DistanceInput, TimeBox } from "./CardioInputs";
import { WeightInput } from "../WeightInput";
import { useSettings } from "@/lib/settings";
import { dispNum, fmtWeight } from "@/lib/units";
import { fmtClock } from "@/lib/restTimer";

export const RIR_OPTIONS = [1, 2, 3, 4, 5];

export function ExerciseCard({
  ex,
  info,
  onPr,
  repTarget,
  startOpen = false,
  load,
}: {
  ex: ActiveExercise;
  info?: Exercise;
  onPr: (name: string, prs: AnyPrType[]) => void;
  repTarget?: string;
  /** Just added on this screen: open it so sets can be logged straight away. */
  startOpen?: boolean;
  /** This week's sets per muscle against the usual week; a busy muscle holds the weight instead of raising it. */
  load?: MuscleLoad;
}) {
  // Newest first. The stall rule needs up to 40 sessions; the suggestion only sees the last 3 (those from the last 6 weeks).
  const sessions = useLiveQuery(() => exerciseSessions(ex.exercise_id, 40), [ex.exercise_id]);
  const last = sessions?.[0];
  const rest = useLiveQuery(() => getRestSec(ex.exercise_id), [ex.exercise_id], 90);
  const { unit, suggestions, rirPrompt } = useSettings();
  const [menu, setMenu] = useState(false);
  const [swapping, setSwapping] = useState(false);
  const [usedFor, setUsedFor] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Collapsed by default, open when just added; tap the title to toggle the sets.
  // A card with a running stopwatch opens too, so the time is in view when coming back to the workout.
  const [collapsed, setCollapsed] = useState(!startOpen && !ex.sets.some((s) => s.timer_from != null));
  // startOpen can arrive after the first render (the page learns the new ids once the add is saved):
  // open the card once then, and never again after that, so a card the user folds stays folded.
  const [openedOnce, setOpenedOnce] = useState(startOpen);
  if (startOpen && !openedOnce) {
    setOpenedOnce(true);
    setCollapsed(false);
  }
  const name = info?.name ?? ex.exercise_id;
  // Cardio logs time and distance: no suggestion, effort prompt or rest timer.
  const cardio = isCardio(ex.exercise_id, info?.category);
  // Minutes a routine set as the target, shown in the empty time box.
  const targetMin = cardio ? minutesOf(ex.target_reps) : null;

  // The options popover closes on a tap outside it or Escape.
  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const lastWork = last?.sets.filter((s) => !s.is_warmup) ?? [];
  // Plateau "Start lighter week": while it runs, Today's suggestion is the lighter one.
  const choices = useLiveQuery(async () => {
    const [[applied, dismissed], routines] = await Promise.all([db.meta.bulkGet([PLATEAU_APPLIED_KEY, PLATEAU_DISMISSED_KEY]), listRoutines()]);
    return { applied: applied?.value, dismissed: dismissed?.value as string[] | undefined, routines };
  }, []);
  const range = parseRepRange(repTarget ?? repTargetFor(ex.target_reps, choices?.routines ?? [], ex.exercise_id, last?.workout.routine_id));
  const points = sessions?.map((s) => ({ date: s.workout.started_at, sets: s.sets })) ?? [];
  const lw = activeLighterWeek(choices?.applied, ex.exercise_id, new Date());
  const usual = lw ? usualSession(points, choices?.applied, ex.exercise_id) : undefined;
  const lighter = usual && lw ? lighterWeekSuggestion(usual.sets, range, info?.equipment ?? "Other", lw) : null;
  // The Suggestions preference hides the regular suggestion; a lighter week the user started still shows.
  const history = points.slice(0, 3).reverse();
  const sug =
    cardio ? null : lighter ?? (last && suggestions ? suggest(history, range, info?.equipment ?? "Other", info?.muscle_groups, new Date(), highLoadMuscle(load, info?.muscle_groups)) : null);
  const allDone = ex.sets.every((s) => s.done);
  const setsDone = ex.sets.filter((s) => s.done).length;
  // Nothing shows until the user's plateau choices are read, so the box does not change after it appears.
  const shown = sug && choices && !allDone ? sug : null;
  // Stalled, and the suggestion would only repeat the weight: the box shows the Stalled lifts card's advice instead.
  const found =
    shown && !lighter && !choices?.dismissed?.includes(ex.exercise_id) && !fixInProgress(choices?.applied, ex.exercise_id, new Date())
      ? detectPlateau(ex.exercise_id, points)
      : null;
  const stall = workoutShowsStall(found, sug, history) ? found : null;
  // Use fills every working set of today's exercise, so the card shows that many sets (the suggestion's own count if there are none).
  const workSets = ex.sets.filter((s) => !s.is_warmup).length || shown?.sets || 0;
  // Advice that is last session again is labelled as such.
  const repeat = !!shown && !!last && repeatsLast({ ...shown, sets: workSets }, last.sets);
  // Once Use is tapped (for this exercise: a swap shows the new one's) or a working set is ticked, the advice is acted on:
  // the box goes, and only a reason worth knowing (time off, a busy week) stays as a grey line under Last time.
  const acted = usedFor === ex.exercise_id || ex.sets.some((s) => s.done && !s.is_warmup);
  const target = shown ? `${workSets}×${shown.reps} @ ${fmtWeight(shown.weight, unit)}` : "";
  const showReason = !stall && (!!shown?.held || !!shown?.timeOff);
  // With the Rate effort preference on, ask for effort on the most recently ticked working set, until it's rated.
  const lastDone = ex.sets.findLast((s) => s.done && !s.is_warmup);
  const rateSet = !cardio && rirPrompt && lastDone?.rir === null ? lastDone : undefined;
  // "Last time": time and distance for cardio logged that way, else sets x reps @ weight.
  const lastText = cardioSummary(lastWork) || (lastWork.length ? formatSets(lastWork, unit) : "");
  const cols = cardio ? "grid-cols-[2rem_1fr_7rem_4rem_2.75rem]" : "grid-cols-[2rem_1fr_4.5rem_4rem_2.75rem]";

  async function tick(setId: string, wasDone: boolean) {
    if (!wasDone && !cardio) restTimer.start(rest ?? 90, `Rest · ${name}`);
    const prs = await toggleSetDone(ex.id, setId);
    if (prs.length) onPr(name, prs);
  }

  function applySuggestion(to: Suggestion | null = sug) {
    if (!to) return;
    setUsedFor(ex.exercise_id);
    for (const s of ex.sets) {
      if (!s.done && !s.is_warmup) void updateSet(ex.id, s.id, { weight: to.weight, reps: to.reps });
    }
  }

  return (
    <section className="card p-3">
      <div className="flex items-start gap-3">
        <Link href={`/exercises/${ex.exercise_id}?from=workout`}>
          <ExerciseDemo urls={info?.image_urls.slice(0, 1) ?? []} alt={name} muscle={info?.muscle_groups[0]} small />
        </Link>
        <button
          type="button"
          className="flex-1 min-w-0 text-left self-stretch flex items-center justify-between gap-2 outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${name}`}
          onClick={() => setCollapsed(!collapsed)}
        >
          <span className="min-w-0">
            <h3 className="font-semibold leading-tight">{name}</h3>
            {!collapsed && (
              <p className="text-xs text-muted mt-0.5">
                {lastText ? `Last time: ${lastText}` : "First time — set a baseline"}
              </p>
            )}
            {!collapsed && shown && acted && showReason && <p className="text-xs text-muted">{shown.reason}</p>}
          </span>
          {collapsed && (
            <span className="shrink-0 text-sm font-semibold tabular-nums text-muted" aria-label={`${setsDone} of ${ex.sets.length} sets done`}>
              {setsDone}/{ex.sets.length}
            </span>
          )}
        </button>
        {!collapsed && (
          <div ref={menuRef} className="relative">
            <button
              className={`size-10 grid place-items-center rounded-full text-text ${menu ? "bg-surface-2" : ""}`}
              onClick={() => setMenu(!menu)}
              aria-label="Options"
              aria-expanded={menu}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {menu && (
              <div role="group" aria-label="Exercise options" className="absolute right-0 top-11 z-20 w-64 card p-1.5 shadow-lg">
                {/* Cardio starts no rest timer, so it has no rest time to set. */}
                {!cardio && (
                <label className="relative flex min-h-12 items-center gap-3 rounded-lg px-2.5 text-[15px] font-semibold">
                  <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <circle cx="12" cy="13" r="8" />
                    <path d="M12 9v4l2.5 2M9.5 3h5" />
                  </svg>
                  <span className="flex-1">Rest timer</span>
                  <span className="text-sm font-medium text-muted" aria-hidden>{fmtClock(rest ?? 90)}</span>
                  <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                  {/* The select sits invisibly over the whole row so a tap anywhere on it opens the picker. */}
                  <select
                    aria-label="Rest timer"
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    value={rest}
                    onChange={(e) => setRestSec(ex.exercise_id, Number(e.target.value))}
                  >
                    {[30, 45, 60, 75, 90, 120, 150, 180, 240, 300].map((s) => (
                      <option key={s} value={s}>{fmtClock(s)}</option>
                    ))}
                  </select>
                </label>
                )}
                <button
                  className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[15px] font-semibold"
                  onClick={() => {
                    setMenu(false);
                    setSwapping(true);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M7 7h11l-3-3M17 17H6l3 3" />
                  </svg>
                  Swap exercise
                </button>
                <div className="mx-1 my-1.5 h-px bg-border" />
                <button
                  className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[15px] font-semibold text-bad"
                  onClick={() => removeExercise(ex.id)}
                >
                  <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5L18 7M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
                  </svg>
                  Remove exercise
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {!collapsed && (
        <>

      {stall && !acted && (
        <div className="mt-3 rounded-xl border border-border px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-muted">{stallLabel(stall)}</p>
          <p className="text-sm">{stall.advice}</p>
        </div>
      )}

      {shown && !stall && !acted && (
        <div className="mt-3 flex items-center gap-3 rounded-xl border border-border px-3 py-2">
          <div className="flex-1 min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-muted">{repeat ? "Repeat last session" : "Suggestion"}</p>
            <p className="font-semibold tabular-nums">{target}</p>
            {showReason && <p className="text-xs text-muted">{shown.reason}</p>}
          </div>
          <button
            className="btn-primary px-5 py-2 text-sm"
            aria-label={`${repeat ? "Repeat last session" : "Use suggestion"}: ${target}`}
            onClick={() => applySuggestion(shown)}
          >
            Use
          </button>
        </div>
      )}

      <div className="mt-3">
        <div className={`grid ${cols} gap-2 text-[11px] uppercase tracking-wide text-muted px-1 mb-1`}>
          <span>Set</span>
          <span>Previous</span>
          <span className="text-center">{cardio ? "Time" : unit}</span>
          <span className="text-center">{cardio ? "Km" : "Reps"}</span>
          <span />
        </div>
        {ex.sets.map((s, i) => {
          const prev = lastWork[i];
          const workIndex = ex.sets.slice(0, i + 1).filter((x) => !x.is_warmup).length;
          return (
            <SwipeToDelete key={s.id} onDelete={() => removeSet(ex.id, s.id)}>
            <div
              className={`grid ${cols} gap-2 items-center rounded-lg px-1 py-1 ${
                s.done ? "bg-good/10" : "bg-bg"
              }`}
            >
              <button
                className={`text-sm font-semibold ${s.is_warmup ? "text-warn" : ""}`}
                onClick={() => updateSet(ex.id, s.id, { is_warmup: !s.is_warmup })}
                title="Tap to toggle warm-up"
              >
                {s.is_warmup ? "W" : workIndex}
              </button>
              <span className="text-xs text-muted truncate">
                {prev ? (isCardioSet(prev) ? prevCardio(prev) : `${dispNum(prev.weight, unit)}×${prev.reps}`) : "—"}
                {s.pr && <span className="ml-1">🏆</span>}
              </span>
              {cardio ? (
                <>
                  <TimeBox
                    sec={s.duration_sec ?? ""}
                    timerFrom={s.timer_from}
                    done={s.done}
                    placeholderSec={targetMin ? targetMin * 60 : (prev?.duration_sec ?? undefined)}
                    setLabel={`set ${i + 1}`}
                    onStart={() => startStopwatch(ex.id, s.id)}
                    onStop={() => stopStopwatch(ex.id, s.id)}
                    onChangeSec={(sec) => updateSet(ex.id, s.id, { duration_sec: sec })}
                  />
                  <DistanceInput
                    className="field h-11 py-1.5 px-1 text-center"
                    label={`Km, set ${i + 1}`}
                    km={s.distance_km ?? ""}
                    placeholderKm={prev?.distance_km ?? undefined}
                    onChangeKm={(km) => updateSet(ex.id, s.id, { distance_km: km })}
                  />
                </>
              ) : (
                <>
                  <WeightInput
                    className="field py-1.5 px-1 text-center"
                    kg={s.weight}
                    unit={unit}
                    placeholderKg={prev?.weight}
                    onChangeKg={(kg) => updateSet(ex.id, s.id, { weight: kg })}
                  />
                  <input
                    className="field py-1.5 px-1 text-center"
                    inputMode="numeric"
                    value={s.reps}
                    placeholder={prev ? String(prev.reps) : "0"}
                    onChange={(e) => updateSet(ex.id, s.id, { reps: e.target.value === "" ? "" : Number(e.target.value) })}
                  />
                </>
              )}
              <button
                onClick={() => tick(s.id, s.done)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  void removeSet(ex.id, s.id);
                }}
                className={`h-9 rounded-lg grid place-items-center font-bold ${
                  s.done ? "bg-good text-white" : "bg-surface-2 border border-border text-muted"
                }`}
                aria-label={s.done ? "Undo set" : "Complete set"}
              >
                ✓
              </button>
            </div>
            </SwipeToDelete>
          );
        })}
      </div>

      {rateSet && (
        <div className="mt-2 rounded-xl bg-surface-2 p-2">
          <p className="text-xs text-muted mb-1.5 px-1">How many more reps could you have done?</p>
          <div className="grid grid-cols-5 gap-1.5">
            {RIR_OPTIONS.map((n) => (
              <button
                key={n}
                className="rounded-lg bg-surface border border-border py-2 text-base font-semibold"
                aria-label={`${n} more reps`}
                onClick={() => updateSet(ex.id, rateSet.id, { rir: n })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex gap-2 mt-2">
        <button className="btn-ghost flex-1 py-2 text-sm" onClick={() => addSet(ex.id)}>+ Add set</button>
      </div>
        </>
      )}

      {swapping && info && (
        <SwapSheet
          current={info}
          onClose={() => setSwapping(false)}
          onPick={async (picked) => {
            await swapExercise(ex.id, picked.id);
            setSwapping(false);
          }}
        />
      )}
    </section>
  );
}

const SWIPE_OPEN = 80;

/** Drag a row left to reveal a Delete button behind it; drag back or tap the row to close. */
function SwipeToDelete({ onDelete, children }: { onDelete: () => void; children: React.ReactNode }) {
  const [x, setX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ px: number; py: number; from: number; horizontal: boolean } | null>(null);
  // A mouse drag ends with a click on the row (a touch swipe does not); set until the next press.
  const dragged = useRef(false);

  return (
    <div className="relative overflow-hidden rounded-lg">
      <button
        className="absolute inset-y-0 right-0 w-20 bg-bad text-white text-sm font-semibold"
        style={{ visibility: x < 0 ? "visible" : "hidden" }}
        tabIndex={x < 0 ? 0 : -1}
        onClick={onDelete}
      >
        Delete
      </button>
      <div
        className={`relative touch-pan-y ${dragging ? "" : "transition-transform duration-150"}`}
        style={{ transform: `translateX(${x}px)` }}
        onPointerDown={(e) => {
          dragged.current = false;
          start.current = { px: e.clientX, py: e.clientY, from: x, horizontal: false };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s) return;
          const dx = e.clientX - s.px;
          if (!s.horizontal) {
            if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(e.clientY - s.py)) return;
            s.horizontal = true;
            setDragging(true);
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }
          setX(Math.max(-SWIPE_OPEN, Math.min(0, s.from + dx)));
        }}
        onPointerUp={() => {
          const s = start.current;
          start.current = null;
          setDragging(false);
          if (s?.horizontal) {
            dragged.current = true;
            setX((v) => (v < -SWIPE_OPEN / 2 ? -SWIPE_OPEN : 0));
          }
        }}
        onPointerCancel={() => {
          start.current = null;
          setDragging(false);
          setX((v) => (v < -SWIPE_OPEN / 2 ? -SWIPE_OPEN : 0));
        }}
        onClickCapture={(e) => {
          // The click that ends a mouse drag is not a tap: swallow it so the row stays as the drag left it.
          if (dragged.current) {
            dragged.current = false;
            e.stopPropagation();
            e.preventDefault();
            return;
          }
          // A tap on an open row closes it instead of acting on the control under it.
          if (x < 0) {
            e.stopPropagation();
            e.preventDefault();
            setX(0);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

const stallLabel = (p: Plateau) =>
  p.advice === FATIGUE_ADVICE ? "Getting harder" : `Stalled for ${p.weeks} weeks`;

export function prText(prs: AnyPrType[]) {
  return prs.map(prLabel).join(" · ");
}

/** Previous column for a cardio set: the time, else the distance. */
const prevCardio = (s: { duration_sec?: number | null; distance_km?: number | null }) =>
  s.duration_sec ? fmtDuration(s.duration_sec) : fmtKm(s.distance_km ?? 0);
