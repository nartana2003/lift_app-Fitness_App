"use client";

import { use, useState } from "react";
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
import { repRangeFrom } from "@/lib/routines";
import { exerciseThumb, recordGainsBySet, type RecordGain } from "@/lib/homeFeed";
import type { PrType } from "@/lib/prs";
import { BodyMap } from "@/components/MuscleIcon";
import { TrophyIcon } from "@/components/HistoryList";
import { MuscleCharts } from "@/components/MuscleCharts";
import { muscleTotals } from "@/lib/muscleSplit";

export default function WorkoutDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { get } = useCatalogue();
  const { unit } = useSettings();
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [saveRoutine, setSaveRoutine] = useState(false);
  const w = useLiveQuery(async () => {
    const row = await db.workouts.get(id);
    return row ? workoutDetail(row) : undefined;
  }, [id], null);
  // Records compare against every earlier workout, like the Home list.
  const records = useLiveQuery(async () => {
    const all = await allWorkouts();
    return { perSet: recordGainsBySet(all) };
  }, []);

  if (w === null) return null;
  if (!w) return <PageHeader title="Workout not found" back="/" />;

  // Est. 1RM is not shown on this page, so it is not counted or badged either.
  const shown = (t: PrType) => t !== "e1rm";
  const recordCount = w.exercises.reduce((n, e) => n + (records?.perSet.get(e.id) ?? []).reduce((a, p) => a + p.filter((g) => shown(g.type)).length, 0), 0);
  // Same count as each exercise card: working sets, or all sets if every one is a warm-up.
  const setCount = w.exercises.reduce((n, e) => n + (e.sets.filter((x) => !x.is_warmup).length || e.sets.length), 0);

  const start = new Date(w.started_at);
  const dur = (Date.parse(w.ended_at!) - start.getTime()) / 1000;
  const muscles = new Map<string, number>();
  for (const e of w.exercises) {
    const n = e.sets.filter((s) => !s.is_warmup).length;
    for (const m of get(e.exercise_id)?.muscle_groups ?? []) muscles.set(m, (muscles.get(m) ?? 0) + n);
  }
  // Most worked first; muscles with only warm-up sets are not highlighted on the map, so not listed.
  const worked = [...muscles].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([m]) => m);

  async function saveSet(s: SetRow, patch: Partial<SetRow>) {
    const row = { ...s, ...patch };
    // Write and queue in one transaction, so a pull cannot land in between.
    await db.transaction("rw", db.sets, db.outbox, async () => {
      await db.sets.put(row);
      await enqueue([{ table: "sets", op: "upsert", row }]);
    });
  }

  return (
    <>
      <PageHeader
        title={w.notes || "Workout"}
        back="/"
        right={
          <div className="flex items-center gap-2">
            {editing && (
              <button className="btn-primary -my-1.5 min-h-11 py-2 text-sm" onClick={() => setEditing(false)}>
                Done
              </button>
            )}
            <button
              className="-my-1.5 -mr-2.5 grid size-11 shrink-0 place-items-center text-muted"
              onClick={() => setMenu(!menu)}
              aria-label="More options"
              aria-expanded={menu}
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
                <circle cx="12" cy="5" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="12" cy="19" r="1.8" />
              </svg>
            </button>
          </div>
        }
      />
      {menu && (
        <div className="card p-2 mb-3">
          {!editing && (
            <button
              className="w-full text-left px-3 py-2.5 rounded-lg active:bg-surface-2"
              onClick={() => {
                setMenu(false);
                setEditing(true);
              }}
            >
              Edit
            </button>
          )}
          <button
            className="w-full text-left px-3 py-2.5 rounded-lg active:bg-surface-2"
            onClick={() => {
              setMenu(false);
              setSaveRoutine(true);
            }}
          >
            Save as routine
          </button>
        </div>
      )}

      <p className="text-sm text-muted -mt-2 mb-4">
        {start.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} ·{" "}
        {start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
      </p>

      <div className="flex justify-between gap-3 mb-4">
        <Stat label="Duration" value={formatDuration(dur)} />
        <Stat label="Volume" value={fmtVolume(w.volume, unit)} />
        <Stat label="Sets" value={String(setCount)} />
        <div>
          <p className="text-[11px] text-muted">Records</p>
          <p className="text-lg font-semibold inline-flex items-center gap-1">
            <TrophyIcon />
            {recordCount}
          </p>
        </div>
      </div>

      <div className="mb-6">
        <BodyMap setsByGroup={Object.fromEntries(muscles)} className="h-44" />
        {worked.length > 0 && (
          <>
            <p className="text-[11px] text-muted mt-4 mb-2">Muscles worked</p>
            <ul className="flex flex-wrap gap-2" aria-label="Muscles worked">
              {worked.map((m) => (
                <li key={m} className="chip">
                  {m}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <h2 className="text-lg font-semibold mb-3">Exercises</h2>
      <div className="space-y-3">
        {w.exercises.map((e) => {
          const info = get(e.exercise_id);
          const name = info?.name ?? e.exercise_id;
          const thumb = exerciseThumb(info?.image_urls, name);
          const working = e.sets.filter((x) => !x.is_warmup).length || e.sets.length;
          const earned = records?.perSet.get(e.id);
          return (
            <section key={e.id} className="card p-4" aria-label={name}>
              <div className="flex items-center gap-3">
                {thumb.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumb.src} alt={name} loading="lazy" className="size-14 shrink-0 rounded-xl object-cover bg-white border border-border" />
                ) : (
                  <span aria-hidden className="size-14 shrink-0 rounded-xl bg-surface-2 text-muted flex items-center justify-center text-xl font-semibold">
                    {thumb.letter}
                  </span>
                )}
                <div className="min-w-0">
                  <h3 className="font-semibold leading-tight">{name}</h3>
                  <p className="text-sm text-muted">
                    {working} set{working === 1 ? "" : "s"}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-[1.5rem_1fr_auto] gap-x-3 px-2 mt-4 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <span>Set</span>
                <span>Weight &amp; reps</span>
                <span />
              </div>
              <ul className="mt-1">
                {e.sets.map((s, i) => {
                  const gains = earned?.[i]?.filter((g) => shown(g.type)) ?? [];
                  // Flex with wrap: the badge is pushed right by ml-auto and drops to its own line when the row is too narrow.
                  return (
                    <li key={s.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 ${i % 2 === 1 ? "bg-surface-2" : ""}`}>
                      <span className="w-6 shrink-0 text-sm font-semibold text-muted">{s.is_warmup ? "W" : i + 1}</span>
                      <div>
                        {editing ? (
                          <div className="flex items-center gap-2">
                            <WeightInput
                              className="field w-20 py-1 text-center"
                              kg={s.weight}
                              unit={unit}
                              onChangeKg={(kg) => void saveSet(s, { weight: kg === "" ? 0 : kg })}
                            />
                            <span className="text-muted">×</span>
                            <input className="field w-16 py-1 text-center" inputMode="numeric" defaultValue={s.reps}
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
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <MuscleCharts
        totals={muscleTotals(w.exercises.map((e) => ({ name: get(e.exercise_id)?.name ?? e.exercise_id, muscles: get(e.exercise_id), sets: e.sets })))}
        totalSets={setCount}
        totalVolume={w.volume}
        unit={unit}
      />

      <button
        className="w-full mt-8 flex items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold text-bad py-3.5"
        onClick={async () => {
          if (confirm("Delete this workout permanently?")) {
            await deleteWorkout(w.id);
            router.replace("/");
          }
        }}
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5L18 7M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
        </svg>
        Delete workout
      </button>

      {saveRoutine && (
        <SaveRoutineSheet
          defaultName={w.notes ?? undefined}
          exercises={w.exercises.map((e) => {
            const work = e.sets.filter((x) => !x.is_warmup);
            return {
              exercise_id: e.exercise_id,
              target_sets: Math.max(1, work.length),
              target_reps: repRangeFrom(work.map((x) => x.reps)),
            };
          })}
          onClose={() => setSaveRoutine(false)}
        />
      )}
    </>
  );
}

/** "+5kg · +150kg vol": each record's gain over the old best, in display units. */
function badgeText(gains: RecordGain[], unit: Unit): string {
  return gains
    .map(({ type, by }) =>
      type === "reps" ? `+${by} rep${by === 1 ? "" : "s"}` : type === "volume" ? `+${fmtVolume(by, unit)} vol` : `+${fmtWeight(by, unit)}`,
    )
    .join(" · ");
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] text-muted">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}
