"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/offline/db";
import { useCatalogue } from "@/lib/catalogue";
import { isCustomId } from "@/lib/customExercises";
import { addExercises, discardWorkout, finishWorkout, stopwatchSetSaved } from "@/lib/workout";
import { restTimer, fmtClock } from "@/lib/restTimer";
import { useSettings } from "@/lib/settings";
import { workoutsBetween } from "@/lib/history";
import { addDays, startOfWeek } from "@/lib/stats";
import { BASELINE_WEEKS, weeklyLoad } from "@/lib/trainingLoad";
import { dispNum } from "@/lib/units";
import type { AnyPrType } from "@/lib/prs";
import { ExerciseCard, prText } from "@/components/workout/ExerciseCard";
import { ExercisePicker } from "@/components/workout/ExercisePicker";
import { PrToast } from "@/components/workout/PrToast";
import { QuickLog } from "@/components/workout/QuickLog";
import { routineExercisesFromActive, type RoutineExerciseInput } from "@/lib/routines";
import { RestTimer } from "@/components/RestTimer";
import { FinishPhotos } from "@/components/progress/PhotosTab";
import { confirmDialog } from "@/components/ConfirmDialog";

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const h = Math.floor(sec / 3600);
  return <span className="tabular-nums">{h > 0 ? `${h}:${fmtClock(sec % 3600).padStart(5, "0")}` : fmtClock(sec)}</span>;
}

export default function WorkoutPage() {
  const router = useRouter();
  const { unit, weekStart } = useSettings();
  const active = useLiveQuery(() => db.active.get("active"), [], null);
  const { get, loading } = useCatalogue();
  // Finished workouts of the usual weeks and this one, read once: the card holds the weight when a muscle is having a busy week.
  const recent = useLiveQuery(() => workoutsBetween(addDays(startOfWeek(new Date(), weekStart), -7 * BASELINE_WEEKS), new Date(Date.now() + 864e5)), [weekStart]);
  const load = useMemo(() => (recent ? weeklyLoad(recent, (id) => get(id), weekStart) : undefined), [recent, get, weekStart]);
  const [picker, setPicker] = useState(false);
  const [pr, setPr] = useState<{ title: string; detail: string } | null>(null);
  const [confirmFinish, setConfirmFinish] = useState(false);
  // Read when Finish is tapped: a stopwatch running then (with at least 1 s) has its set saved too.
  const [runSaved, setRunSaved] = useState(false);
  const [saveRoutine, setSaveRoutine] = useState<{ exercises: RoutineExerciseInput[]; name: string } | null>(null);
  // Finish sheet: progress photos and "save as routine" for the saved workout.
  const [photosFor, setPhotosFor] = useState<string | null>(null);
  // Cards added on this screen start open; the ones already there when it loaded stay collapsed.
  const [added, setAdded] = useState<string[]>([]);
  const clearPr = useCallback(() => setPr(null), []);

  const leaving = useRef(false);
  // Workouts are started from Home; with nothing running there's nothing to show here.
  useEffect(() => {
    if (active === undefined && !leaving.current) router.replace("/");
  }, [active, router]);

  if (!active) {
    // The workout is saved; one sheet offers progress photos and, when there is one, "save as routine".
    if (photosFor) {
      return (
        <FinishPhotos
          workoutId={photosFor}
          routine={saveRoutine ? { exercises: saveRoutine.exercises, defaultName: saveRoutine.name || undefined } : undefined}
          onDone={() => router.push(`/history/${photosFor}`)}
        />
      );
    }
    return null;
  }

  const doneSets = active.exercises.flatMap((e) => e.sets).filter((s) => s.done).length;
  const volume = active.exercises
    .flatMap((e) => e.sets)
    .filter((s) => s.done && !s.is_warmup)
    .reduce((a, s) => a + (Number(s.reps) || 0) * (Number(s.weight) || 0), 0);

  async function finish() {
    if (!active) return;
    restTimer.stop();
    // Offer to save it as a routine, unless it already came from one.
    const asRoutine = active.routine_id ? [] : routineExercisesFromActive(active);
    leaving.current = true;
    const id = await finishWorkout();
    if (id) {
      // Offer progress photos (front / side / back) linked to this workout.
      setConfirmFinish(false);
      if (asRoutine.length > 0) setSaveRoutine({ exercises: asRoutine, name: active.name ?? "" });
      setPhotosFor(id);
      return;
    }
    router.push("/");
  }

  return (
    <>
      <header className="sticky top-0 z-20 -mx-4 px-4 pt-safe pb-3 bg-bg/95 backdrop-blur border-b border-border">
        <div className="flex items-center gap-3">
          <button className="-ml-1 p-1 text-muted" onClick={() => router.push("/")} aria-label="Minimise workout">
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
          </button>
          <div className="flex-1">
            <p className="text-xs text-muted">{active.name ?? "Workout"}</p>
            <p className="text-2xl font-bold"><Elapsed since={active.started_at} /></p>
          </div>
          <div className="text-right text-xs text-muted">
            <p>{doneSets} sets</p>
            <p>{Math.round(dispNum(volume, unit)).toLocaleString()} {unit}</p>
          </div>
          <button className="btn-primary py-2" onClick={() => {
              // A stopwatch still running at Finish is stopped and its set saved (finishWorkout), unless it has nothing on it yet.
              setRunSaved(stopwatchSetSaved(active));
              setConfirmFinish(true);
            }}>Finish</button>
        </div>
      </header>

      <div className="space-y-3 mt-3">
        {/* A custom exercise deleted before the cascade existed leaves a dangling id: skip it, never show the id. */}
        {active.exercises.filter((ex) => loading || !isCustomId(ex.exercise_id) || get(ex.exercise_id)).map((ex) => (
          <ExerciseCard
            key={ex.id}
            ex={ex}
            info={get(ex.exercise_id)}
            onPr={(name, prs: AnyPrType[]) => setPr({ title: name, detail: prText(prs) })}
            startOpen={added.includes(ex.id)}
            load={load}
          />
        ))}
      </div>

      <button className="btn-ghost w-full mt-3" onClick={() => setPicker(true)}>
        + Add exercise
      </button>

      <QuickLog
        unit={unit}
        nameOf={(id) => get(id)?.name}
        onPr={(id, prs: AnyPrType[]) => setPr({ title: get(id)?.name ?? id, detail: prText(prs) })}
      />

      <button
        className="w-full mt-6 flex items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold text-bad py-3.5"
        onClick={async () => {
          const ok = await confirmDialog({
            title: "Delete this workout?",
            body: "Nothing will be saved.",
            confirmLabel: "Delete",
            cancelLabel: "Keep",
            destructive: true,
          });
          if (ok) {
            restTimer.stop();
            leaving.current = true;
            await discardWorkout();
            router.replace("/");
          }
        }}
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5L18 7M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
        </svg>
        Delete workout
      </button>

      <RestTimer />
      {pr && <PrToast title={pr.title} detail={pr.detail} onDone={clearPr} />}
      {picker && (
        <ExercisePicker
          onClose={() => setPicker(false)}
          onAdd={async (ids) => {
            const newIds = await addExercises(ids);
            setAdded((a) => [...a, ...newIds]);
            setPicker(false);
          }}
        />
      )}

      {confirmFinish && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end" onClick={() => setConfirmFinish(false)}>
          <div className="w-full max-w-lg mx-auto card rounded-b-none p-5 pb-safe space-y-3" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold">Finish workout?</h2>
            <p className="text-sm text-muted">
              {doneSets + (runSaved ? 1 : 0)} completed sets will be saved.
              {runSaved && " The running timer is stopped and its set saved."}
              {active.exercises.some((e) => e.sets.some((s) => !s.done && !(runSaved && s.timer_from != null))) && " Unticked sets are dropped."}
            </p>
            <button className="btn-primary w-full" onClick={finish}>Save workout</button>
            <button className="btn-ghost w-full" onClick={() => setConfirmFinish(false)}>Keep going</button>
          </div>
        </div>
      )}
    </>
  );
}
