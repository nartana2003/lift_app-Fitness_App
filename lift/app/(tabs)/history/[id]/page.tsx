"use client";

import { use, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { PageHeader } from "@/components/PageHeader";
import { useCatalogue } from "@/lib/catalogue";
import { db, type SetRow } from "@/lib/offline/db";
import { deleteWorkout, enqueue } from "@/lib/offline/sync";
import { allWorkouts, workoutDetail } from "@/lib/history";
import { formatDuration } from "@/lib/stats";
import { WeightInput } from "@/components/WeightInput";
import { useSettings } from "@/lib/settings";
import { dispNum, fmtVolume, fmtWeight, type Unit } from "@/lib/units";
import { SaveRoutineSheet } from "@/components/routines/SaveRoutineSheet";
import { routineExerciseFromLogged } from "@/lib/routines";
import { exerciseThumb, recordGainsBySet, type RecordGain } from "@/lib/homeFeed";
import type { AnyPrType } from "@/lib/prs";
import { fmtDuration, fmtKm, isCardio, isCardioSet } from "@/lib/cardio";
import { DistanceInput, DurationInput } from "@/components/workout/CardioInputs";
import { BodyMap } from "@/components/MuscleIcon";
import { DELETE_WORKOUT, TrophyIcon } from "@/components/HistoryList";
import { confirmDialog } from "@/components/ConfirmDialog";
import { MuscleCharts } from "@/components/MuscleCharts";
import { muscleTotals } from "@/lib/muscleSplit";
import { addPastExercises, addPastSet, removePastSets } from "@/lib/pastWorkout";
import { ExercisePicker } from "@/components/workout/ExercisePicker";

export default function WorkoutDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { get } = useCatalogue();
  const { unit } = useSettings();
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  // Sets added in this edit: they are removed without asking, and the ones left blank go when it ends.
  const [added, setAdded] = useState<string[]>([]);
  const addedRef = useRef<string[]>([]);
  const [menu, setMenu] = useState(false);
  const [saveRoutine, setSaveRoutine] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const dotsRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const w =useLiveQuery(async () => {
    const row = await db.workouts.get(id);
    return row ? workoutDetail(row) : undefined;
  }, [id], null);
  // Records compare against every earlier workout, like the Home list.
  const records = useLiveQuery(async () => {
    const all = await allWorkouts();
    return { perSet: recordGainsBySet(all) };
  }, []);

  // Leaving the page without Done ends the edit too.
  useEffect(() => {
    addedRef.current = added;
  }, [added]);
  useEffect(() => () => void removePastSets(addedRef.current, true), []);

  // Open: focus the first item. Outside tap, Escape or focus leaving closes it; Escape returns focus to the button.
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        dotsRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);

  if (w === null) return null;
  if (!w) return <PageHeader title="Workout not found" back="/" />;

  // Est. 1RM is not shown on this page, so it is not counted or badged either.
  const shown = (t: AnyPrType) => t !== "e1rm";
  const recordCount = w.exercises.reduce((n, e) => n + (records?.perSet.get(e.id) ?? []).reduce((a, p) => a + p.filter((g) => shown(g.type)).length, 0), 0);
  // Same count as each exercise card: working sets, or all sets if every one is a warm-up.
  const setCount = w.exercises.reduce((n, e) => n + (e.sets.filter((x) => !x.is_warmup).length || e.sets.length), 0);

  // The last set has no remove button: Delete workout in the menu covers that.
  const canRemove = editing && w.exercises.reduce((n, e) => n + e.sets.length, 0) > 1;

  const start = new Date(w.started_at);
  const dur = (Date.parse(w.ended_at!) - start.getTime()) / 1000;
  const muscles = new Map<string, number>();
  for (const e of w.exercises) {
    const n = e.sets.filter((s) => !s.is_warmup).length;
    for (const m of get(e.exercise_id)?.muscle_groups ?? []) muscles.set(m, (muscles.get(m) ?? 0) + n);
  }

  function closeMenu() {
    setMenu(false);
    dotsRef.current?.focus();
  }

  async function remove() {
    if (await confirmDialog(DELETE_WORKOUT)) {
      await deleteWorkout(w!.id);
      router.replace("/");
    }
  }

  async function saveSet(s: SetRow, patch: Partial<SetRow>) {
    // Write and queue in one transaction, so a pull cannot land in between.
    await db.transaction("rw", db.sets, db.outbox, async () => {
      // The stored row, not the rendered one: a second quick edit would undo the first.
      const cur = await db.sets.get(s.id);
      if (!cur) return;
      const row = { ...cur, ...patch };
      await db.sets.put(row);
      await enqueue([{ table: "sets", op: "upsert", row }]);
    });
  }

  // Reps save on blur, which a tap on a button does not always cause (iOS).
  const saveTyping = () => (document.activeElement as HTMLElement | null)?.blur();

  async function addSet(workoutExerciseId: string) {
    saveTyping();
    const setId = await addPastSet(workoutExerciseId);
    if (setId) setAdded((cur) => [...cur, setId]);
  }

  async function addExercises(exerciseIds: string[]) {
    setPicking(false);
    const setIds = await addPastExercises(w!.id, exerciseIds);
    setAdded((cur) => [...cur, ...setIds]);
  }

  async function removeSet(s: SetRow, only: boolean) {
    saveTyping();
    const ok =
      added.includes(s.id) ||
      (await confirmDialog({
        title: "Remove this set?",
        body: only
          ? "It is the only set of this exercise, so the exercise is removed too. Both are removed from your history for good."
          : "It is removed from your history for good.",
        confirmLabel: "Remove",
        destructive: true,
      }));
    if (ok) await removePastSets([s.id]);
  }

  function finishEditing() {
    saveTyping();
    setEditing(false);
    setAdded([]);
    void removePastSets(added, true);
  }

  return (
    <>
      <PageHeader
        title={w.notes || "Workout"}
        back="/"
        right={
          <div className="flex items-center gap-2">
            {editing && (
              <button className="btn-primary -my-1.5 min-h-11 py-2 text-sm" onClick={finishEditing}>
                Done
              </button>
            )}
            <div
              ref={menuRef}
              className="relative"
              onBlur={(e) => {
                // Focus moving to something outside the menu and its button (Tab) closes it.
                if (menu && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setMenu(false);
              }}
            >
              <button
                ref={dotsRef}
                className={`-my-1.5 -mr-2.5 grid size-11 shrink-0 place-items-center rounded-full text-muted ${menu ? "bg-surface-2" : ""}`}
                onClick={() => (menu ? closeMenu() : setMenu(true))}
                aria-label="More options"
                aria-haspopup="menu"
                aria-expanded={menu}
                aria-controls={menu ? menuId : undefined}
              >
                <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
                  <circle cx="12" cy="5" r="1.8" />
                  <circle cx="12" cy="12" r="1.8" />
                  <circle cx="12" cy="19" r="1.8" />
                </svg>
              </button>
              {menu && (
                <div
                  id={menuId}
                  role="menu"
                  aria-label="Workout options"
                  className="absolute right-0 top-full z-20 mt-1 w-52 rounded-2xl border border-border bg-surface p-1.5 shadow-md"
                  onKeyDown={(e) => {
                    // Arrow keys move between the items, wrapping at either end.
                    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                    e.preventDefault();
                    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
                    const i = items.indexOf(document.activeElement as HTMLElement);
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    items[i < 0 ? (step > 0 ? 0 : items.length - 1) : (i + step + items.length) % items.length]?.focus();
                  }}
                >
                  {!editing && (
                    <MenuItem label="Edit" onClick={() => { closeMenu(); setEditing(true); }}>
                      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4" />
                    </MenuItem>
                  )}
                  <MenuItem label="Save as routine" onClick={() => { closeMenu(); setSaveRoutine(true); }}>
                    <path d="M6 3h9a1 1 0 0 1 1 1v17l-5.5-4L5 21V4a1 1 0 0 1 1-1zM19 3v5M16.5 5.5h5" />
                  </MenuItem>
                  <MenuItem label="Delete workout" danger onClick={() => { closeMenu(); void remove(); }}>
                    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5L18 7M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
                  </MenuItem>
                </div>
              )}
            </div>
          </div>
        }
      />

      <p className="text-sm text-muted -mt-2 mb-4">
        {start.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} ·{" "}
        {start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
      </p>

      {/* Body maps on the left (about 60%), the four stats stacked on the right. */}
      <div className="mb-6 grid grid-cols-[max-content_minmax(7rem,1fr)] items-center gap-4">
        {/* Explicit width: Safari does not derive it from the aspect-ratio, which squeezed the stats. */}
        <BodyMap setsByGroup={Object.fromEntries(muscles)} className="h-48 w-24" />
        <div data-testid="detail-stats" className="space-y-3 min-w-[7rem]">
          <Stat label="Duration" value={formatDuration(dur)} />
          <Stat label="Volume" value={fmtVolume(w.volume, unit)} />
          <Stat label="Sets" value={String(setCount)} />
          <div>
            <p className="text-[11px] text-muted whitespace-nowrap">Records</p>
            <p className="text-lg font-semibold whitespace-nowrap inline-flex items-center gap-1">
              <TrophyIcon />
              {recordCount}
            </p>
          </div>
        </div>
      </div>

      <h2 className="text-lg font-semibold mb-3">Exercises</h2>
      <div className="space-y-2.5">
        {w.exercises.map((e) => {
          const info = get(e.exercise_id);
          const name = info?.name ?? e.exercise_id;
          const thumb = exerciseThumb(info?.image_urls, name);
          const working = e.sets.filter((x) => !x.is_warmup).length || e.sets.length;
          const earned = records?.perSet.get(e.id);
          // Cardio logged as time and distance (older cardio logged as kg and reps shows as it was).
          const asCardio = (s: SetRow) => isCardioSet(s) || (isCardio(e.exercise_id, info?.category) && !(s.reps > 0));
          const cardio = e.sets.length > 0 && e.sets.every(asCardio);
          return (
            <section key={e.id} className="card px-3.5 pb-2 pt-3" aria-label={name}>
              <div className="flex items-center gap-3">
                {thumb.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumb.src} alt={name} loading="lazy" className="size-11 shrink-0 rounded-[10px] object-cover bg-white border border-border" />
                ) : (
                  <span aria-hidden className="size-11 shrink-0 rounded-[10px] bg-surface-2 text-muted flex items-center justify-center text-base font-semibold">
                    {thumb.letter}
                  </span>
                )}
                <div className="min-w-0">
                  <h3 className="font-semibold leading-tight">{name}</h3>
                  <p className="text-xs text-muted">
                    {working} set{working === 1 ? "" : "s"}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-[1.5rem_1fr_auto] gap-x-3 px-2 mt-1.5 h-[22px] items-center text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
                <span>Set</span>
                <span>{cardio ? "Time & distance" : "Weight & reps"}</span>
                <span />
              </div>
              <ul>
                {e.sets.map((s, i) => {
                  const gains = earned?.[i]?.filter((g) => shown(g.type)) ?? [];
                  // Flex with wrap: the badge is pushed right by ml-auto and drops to its own line when the row is too narrow.
                  // The X sits in the right padding, beside the inputs (44px with the row's padding) even when the badge drops.
                  return (
                    <li key={s.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[34px] rounded-[10px] ${canRemove ? "relative py-[5px] pl-2 pr-10" : "px-2"} ${i % 2 === 1 ? "bg-surface-2" : ""}`}>
                      <span className="w-6 shrink-0 text-sm font-semibold text-muted">{s.is_warmup ? "W" : i + 1}</span>
                      <div>
                        {asCardio(s) ? (
                          editing ? (
                            <div className="flex items-center gap-2">
                              <DurationInput
                                className="field w-24 py-1 text-center"
                                label={`Time, set ${i + 1}`}
                                sec={s.duration_sec ?? ""}
                                onChangeSec={(sec) => void saveSet(s, { duration_sec: sec || null })}
                              />
                              <DistanceInput
                                className="field w-20 py-1 text-center"
                                label={`Km, set ${i + 1}`}
                                km={s.distance_km ?? ""}
                                onChangeKm={(km) => void saveSet(s, { distance_km: km || null })}
                              />
                              <span className="text-sm text-muted">km</span>
                            </div>
                          ) : (
                            <p className="text-sm font-medium whitespace-nowrap">{cardioLine(s)}</p>
                          )
                        ) : editing ? (
                          <div className="flex items-center gap-2">
                            <WeightInput
                              className="field w-20 py-1 text-center"
                              kg={s.weight || ""}
                              unit={unit}
                              onChangeKg={(kg) => void saveSet(s, { weight: kg === "" ? 0 : kg })}
                            />
                            <span className="text-muted">×</span>
                            <input className="field w-16 py-1 text-center" inputMode="numeric" aria-label={`Reps, set ${i + 1}`} placeholder="0" defaultValue={s.reps || ""}
                              onBlur={(ev) => saveSet(s, { reps: Number(ev.target.value) || 0 })} />
                          </div>
                        ) : (
                          <p className="text-sm font-medium whitespace-nowrap">{dispNum(s.weight, unit)}{unit} × {s.reps}</p>
                        )}
                      </div>
                      {/* One combined record badge per set, on one line, right-aligned. */}
                      {gains.length > 0 && (
                        <p className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] font-medium">
                          <TrophyIcon />
                          <span className="sr-only">Records: </span>
                          {badgeText(gains, unit)}
                        </p>
                      )}
                      {canRemove && (
                        <button
                          className="absolute right-0 top-0 grid size-11 place-items-center text-muted"
                          aria-label={`Remove set ${i + 1} of ${name}`}
                          onClick={() => void removeSet(s, e.sets.length === 1)}
                        >
                          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                            <path d="M6 6l12 12M18 6L6 18" />
                          </svg>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {editing && (
                <button className="btn-ghost mb-1.5 mt-2 min-h-11 w-full py-2 text-sm" aria-label={`Add set to ${name}`} onClick={() => void addSet(e.id)}>
                  + Add set
                </button>
              )}
            </section>
          );
        })}
        {editing && (
          <button className="btn-ghost w-full" onClick={() => { saveTyping(); setPicking(true); }}>
            + Add exercises
          </button>
        )}
      </div>

      <MuscleCharts
        totals={muscleTotals(w.exercises.map((e) => ({ name: get(e.exercise_id)?.name ?? e.exercise_id, muscles: get(e.exercise_id), sets: e.sets })))}
        totalSets={setCount}
        totalVolume={w.volume}
        unit={unit}
      />

      {picking && <ExercisePicker onAdd={(ids) => void addExercises(ids)} onClose={() => setPicking(false)} />}

      {saveRoutine && (
        <SaveRoutineSheet
          defaultName={w.notes ?? undefined}
          exercises={w.exercises.map((e) => routineExerciseFromLogged(e.exercise_id, e.sets))}
          onClose={() => setSaveRoutine(false)}
        />
      )}
    </>
  );
}

/** "+5kg · +150kg vol": each record's gain over the old best, in display units. Cardio: "+2:00 · +0.5 km · -0:12 /km". */
function badgeText(gains: RecordGain[], unit: Unit): string {
  return gains
    .map(({ type, by }) =>
      type === "reps" ? `+${by} rep${by === 1 ? "" : "s"}`
      : type === "volume" ? `+${fmtVolume(by, unit)} vol`
      : type === "duration" ? `+${fmtDuration(by)}`
      : type === "distance" ? `+${fmtKm(by)}`
      : type === "pace" ? `-${fmtDuration(by)} /km`
      : `+${fmtWeight(by, unit)}`,
    )
    .join(" · ");
}

/** "20:00 · 6.2 km", or "0:00" for a cardio set with nothing logged. */
function cardioLine(s: SetRow): string {
  const parts = [s.duration_sec ? fmtDuration(s.duration_sec) : "", s.distance_km ? fmtKm(s.distance_km) : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : "0:00";
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] text-muted whitespace-nowrap">{label}</p>
      <p className="text-lg font-semibold whitespace-nowrap">{value}</p>
    </div>
  );
}

function MenuItem({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      role="menuitem"
      className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none ${danger ? "text-bad" : ""}`}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" className={`size-5 shrink-0 ${danger ? "" : "text-muted"}`} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
      </svg>
      {label}
    </button>
  );
}
