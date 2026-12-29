"use client";

import { useEffect, useRef, useState } from "react";
import { db, uuid, type ActiveExercise, type ActiveSet, type ActiveWorkout } from "@/lib/offline/db";
import { exerciseBests } from "@/lib/history";
import { applySet, prsForNewSets, type AnyPrType, type Bests } from "@/lib/prs";
import { fmtDuration, isCardio, isCardioSet, parseDuration } from "@/lib/cardio";
import { clampDistanceKm, clampDurationSec, parseCardioLog } from "@/lib/cardioParse";
import { dispNum, type Unit } from "@/lib/units";
import { appendSpoken, getRecognition, speechError, spokenText, type Recognition } from "@/lib/speech";

/** The parse-log route (app/api/ai/parse-log). */
export const ROUTE = "/api/ai/parse-log";

/** Same caps as lib/ai/parse-log.ts (MAX_TEXT, MAX_EXERCISES, MAX_SETS, MAX_REPS, MAX_WEIGHT_KG, MAX_ALTERNATES). */
export const MAX_TEXT = 1_000;
export const MAX_EXERCISES = 20;
export const MAX_SETS = 20;
export const MAX_REPS = 100;
export const MAX_WEIGHT_KG = 1_000;
export const MAX_ALTERNATES = 4;
const MAX_NAME = 80;

export const MSG_UNAVAILABLE = "Quick log is not available right now. You can still add exercises by hand.";
export const MSG_OFFLINE = "You are offline. You can still add exercises by hand.";
export const MSG_FAILED = "Could not read that. You can still add exercises by hand.";
export const MSG_EMPTY = "Nothing to log was found. Try something like bench 3x8 at 60.";
export const MSG_SAVE_FAILED = "Could not add those sets. Try again.";

/** A strength set, or a cardio one (reps 0, no weight, time and/or distance). */
export type QuickLogSet = { reps: number; weight_kg: number | null; duration_sec?: number | null; distance_km?: number | null };

/** One parsed exercise, as shown in the preview. */
export type QuickLogItem = {
  /** The user's words (or the catalogue name). */
  name: string;
  /** Best catalogue id the app knows, or null when nothing matched. */
  exercise_id: string | null;
  confidence: "high" | "low" | "none";
  /** Other known catalogue ids, best first (the "Did you mean" picker). */
  alternates: string[];
  sets: QuickLogSet[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Plain display name: no control characters or angle brackets, capped. */
function safeName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
  return s || null;
}

function cleanSet(v: unknown): QuickLogSet | null {
  if (!isObj(v)) return null;
  if (typeof v.reps !== "number" || !Number.isFinite(v.reps)) return null;
  const reps = Math.min(Math.round(v.reps), MAX_REPS);
  if (reps < 1) return null;
  const w = v.weight_kg;
  const weight_kg =
    typeof w === "number" && Number.isFinite(w) && w > 0 ? Math.min(Math.round(w * 100) / 100, MAX_WEIGHT_KG) : null;
  return { reps, weight_kg };
}

const blankCardio = (): QuickLogSet => ({ reps: 0, weight_kg: null, duration_sec: null, distance_km: null });

/** Time and distance only; with neither, one empty set so the preview asks for the time. */
function cleanCardioSets(raw: unknown[]): QuickLogSet[] {
  const sets = raw
    .filter(isObj)
    .map((v): QuickLogSet => ({ ...blankCardio(), duration_sec: clampDurationSec(v.duration_sec), distance_km: clampDistanceKm(v.distance_km) }))
    .filter(isCardioSet)
    .slice(0, MAX_SETS);
  return sets.length ? sets : [blankCardio()];
}

/**
 * Checks the route's 200 body on the client. Ids the app does not know
 * (`known`) are dropped (an unknown best id becomes null, so the user picks).
 * Exercises with no usable sets are dropped (a cardio exercise is kept, with no
 * reps sets). Null when the shape is unusable.
 */
export function parseQuickLog(body: unknown, known: (id: string) => boolean): QuickLogItem[] | null {
  if (!isObj(body) || !Array.isArray(body.exercises)) return null;
  const out: QuickLogItem[] = [];
  for (const raw of body.exercises as unknown[]) {
    if (out.length >= MAX_EXERCISES) break;
    if (!isObj(raw)) continue;
    const id = typeof raw.exercise_id === "string" && known(raw.exercise_id) ? raw.exercise_id : null;
    const rawSets = Array.isArray(raw.sets) ? (raw.sets as unknown[]) : [];
    const sets =
      id !== null && isCardio(id)
        ? cleanCardioSets(rawSets)
        : rawSets
            .map(cleanSet)
            .filter((s): s is QuickLogSet => s !== null)
            .slice(0, MAX_SETS);
    if (sets.length === 0) continue;
    const alternates: string[] = [];
    if (Array.isArray(raw.alternates)) {
      for (const a of raw.alternates as unknown[]) {
        if (typeof a === "string" && a !== id && known(a) && !alternates.includes(a)) alternates.push(a);
        if (alternates.length >= MAX_ALTERNATES) break;
      }
    }
    const name = safeName(raw.name);
    if (!name && !id) continue;
    const confidence = id === null ? "none" : raw.confidence === "high" ? "high" : "low";
    out.push({ name: name ?? "Exercise", exercise_id: id, confidence, alternates, sets });
  }
  return out;
}

/** Active-workout rows for confirmed items (sets already done, weights in kg). */
export function toActiveExercises(items: { exercise_id: string; sets: QuickLogSet[] }[], makeId: () => string = uuid): ActiveExercise[] {
  return items.map((it) => ({
    id: makeId(),
    exercise_id: it.exercise_id,
    sets: it.sets.map(
      (s): ActiveSet => ({
        id: makeId(),
        reps: s.reps,
        weight: s.weight_kg ?? 0,
        is_warmup: false,
        rir: null,
        done: true,
        ...(isCardioSet(s) ? { duration_sec: s.duration_sec || "", distance_km: s.distance_km || "" } : {}),
      }),
    ),
  }));
}

const PR_ORDER: readonly AnyPrType[] = ["weight", "reps", "e1rm", "volume", "duration", "distance", "pace"];

/** An active-workout set as lib/prs reads it. */
const toSetLike = (s: ActiveSet) => ({
  reps: Number(s.reps) || 0,
  weight: Number(s.weight) || 0,
  is_warmup: s.is_warmup,
  duration_sec: Number(s.duration_sec) || 0,
  distance_km: Number(s.distance_km) || 0,
});

/**
 * Quick-logged rows with their PRs marked, the same way ticking each set by
 * hand would (lib/workout.ts toggleSetDone): bests from finished workouts,
 * no celebration the first time an exercise is logged, then each set in
 * order. Done sets for the same exercise already in this workout (or earlier
 * in the same quick log) count as prior bests, so they do not re-trigger.
 * `bestsOf` is injectable for tests. Returns new rows; does not mutate.
 */
export async function markQuickLogPrs(
  rows: ActiveExercise[],
  workout: ActiveWorkout,
  bestsOf: (exerciseId: string, excludeWorkoutId: string) => Promise<Bests> = exerciseBests,
): Promise<ActiveExercise[]> {
  const out: ActiveExercise[] = [];
  for (const row of rows) {
    let bests = await bestsOf(row.exercise_id, workout.id);
    const hadHistory = bests.weight > 0 || Object.keys(bests.repsAtWeight).length > 0;
    for (const prior of [...workout.exercises, ...out]) {
      if (prior.exercise_id !== row.exercise_id) continue;
      for (const s of prior.sets) {
        if (s.done) bests = applySet(bests, toSetLike(s));
      }
    }
    const prs = prsForNewSets(row.sets.map(toSetLike), bests, hadHistory);
    out.push({ ...row, sets: row.sets.map((s, i) => (prs[i].length ? { ...s, pr: prs[i] } : { ...s })) });
  }
  return out;
}

/** Every PR type on a row's sets, in label order (for the PR toast). */
export function rowPrs(row: ActiveExercise): AnyPrType[] {
  const seen = new Set(row.sets.flatMap((s) => s.pr ?? []));
  return PR_ORDER.filter((p) => seen.has(p));
}

/**
 * Appends confirmed items to the running workout. Returns false when no workout is running.
 * Sets are checked for PRs like hand-ticked sets; `onPr` is called once per
 * exercise that set any, after the rows are saved.
 */
export async function logToWorkout(
  items: { exercise_id: string; sets: QuickLogSet[] }[],
  onPr?: (exerciseId: string, prs: AnyPrType[]) => void,
): Promise<boolean> {
  let rows = toActiveExercises(items);
  const current = await db.active.get("active");
  if (!current) return false;
  try {
    rows = await markQuickLogPrs(rows, current);
  } catch {
    // PR check is a bonus: the sets are still logged without it.
  }
  let ok = false;
  await db.transaction("rw", db.active, async () => {
    const w = await db.active.get("active");
    if (!w) return;
    w.exercises.push(...rows);
    await db.active.put(w);
    ok = true;
  });
  if (ok && onPr) {
    for (const r of rows) {
      const prs = rowPrs(r);
      if (prs.length) onPr(r.exercise_id, prs);
    }
  }
  return ok;
}

/** "6.0", "0.75": at least one decimal. */
const kmText = (km: number) => (Number.isInteger(Math.round(km * 1000) / 100) ? km.toFixed(1) : km.toFixed(2));

/** "Time 20:00, Km 6.0", "2 x Time 5:00", or "No time given". */
function cardioSetsSummary(sets: QuickLogSet[]): string {
  const groups: { text: string; n: number }[] = [];
  for (const s of sets) {
    const parts = [s.duration_sec ? `Time ${fmtDuration(s.duration_sec)}` : "", s.distance_km ? `Km ${kmText(s.distance_km)}` : ""];
    const text = parts.filter(Boolean).join(", ") || "No time given";
    const last = groups[groups.length - 1];
    if (last && last.text === text) last.n++;
    else groups.push({ text, n: 1 });
  }
  return groups.map((g) => (g.n > 1 ? `${g.n} x ${g.text}` : g.text)).join("; ");
}

/** "3 x 8 @ 60kg", "8, 8, 6 @ 60kg", "3 x 10" for bodyweight, or a cardio time and distance. */
export function setsSummary(sets: QuickLogSet[], unit: Unit): string {
  if (sets.every((s) => s.reps === 0)) return cardioSetsSummary(sets);
  const groups: { reps: number; w: number | null; n: number }[] = [];
  for (const s of sets) {
    const w = s.weight_kg === null ? null : dispNum(s.weight_kg, unit);
    const last = groups[groups.length - 1];
    if (last && last.reps === s.reps && last.w === w) last.n++;
    else groups.push({ reps: s.reps, w, n: 1 });
  }
  return groups.map((g) => `${g.n} x ${g.reps}${g.w === null ? "" : ` @ ${g.w}${unit}`}`).join(", ");
}

type Row = QuickLogItem & { pick: string | null; keep: boolean; time: string };

const isCardioRow = (r: Row) => (r.pick === null ? r.sets.every((s) => s.reps === 0) : isCardio(r.pick));

/** The sets as they would be logged for the picked exercise; a typed time fills the sets with none. */
function rowSets(r: Row): QuickLogSet[] {
  if (!isCardioRow(r)) return r.sets.filter((s) => s.reps > 0);
  const typed = parseDuration(r.time) || null;
  const timed = r.sets.filter(isCardioSet);
  return (timed.length ? timed : [blankCardio()]).map((s) => ({ ...s, duration_sec: s.duration_sec ?? typed }));
}

/** A row needs a picked exercise, and reps (strength) or a time or distance (cardio). */
function canLog(r: Row): boolean {
  const sets = rowSets(r);
  if (r.pick === null || sets.length === 0) return false;
  if (!isCardioRow(r)) return true;
  return parseDuration(r.time) !== null && sets.every(isCardioSet);
}

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "preview"; rows: Row[]; saving: boolean; saveError?: string };

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Quick-log box for the live workout: type (or dictate) "bench 3x8 at 60",
 * preview the parsed sets matched to the catalogue, confirm to add them.
 * Nothing is logged before confirmation. Any failure shows a short message;
 * manual logging is untouched.
 */
export function QuickLog({
  unit,
  nameOf,
  onPr,
  onLog = (items) => logToWorkout(items, onPr),
}: {
  unit: Unit;
  /** Catalogue name for an id, or undefined when the app does not know it. */
  nameOf: (id: string) => string | undefined;
  /** Called per logged exercise that set a PR (used by the default onLog only). */
  onPr?: (exerciseId: string, prs: AnyPrType[]) => void;
  onLog?: (items: { exercise_id: string; sets: QuickLogSet[] }[]) => Promise<boolean | void>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  // Voice: the mic shows only where the browser has speech recognition.
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [micMsg, setMicMsg] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  useEffect(() => {
    setCanSpeak(getRecognition() !== null);
    return () => rec.current?.stop();
  }, []);

  const toggleMic = () => {
    if (listening) {
      rec.current?.stop();
      return;
    }
    const Ctor = getRecognition();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.continuous = true;
    r.interimResults = true;
    // Words show as they are said, after what was already in the box.
    const before = text;
    r.onresult = (e) => {
      setText(appendSpoken(before, spokenText(e), MAX_TEXT));
      setState((s) => (s.kind === "error" ? { kind: "idle" } : s));
    };
    r.onerror = (e) => setMicMsg(speechError(e.error));
    r.onend = () => setListening(false);
    rec.current = r;
    setMicMsg(null);
    try {
      r.start();
      setListening(true);
    } catch {
      setMicMsg(speechError("failed"));
    }
  };

  const close = () => {
    rec.current?.stop();
    setOpen(false);
    setText("");
    setState({ kind: "idle" });
  };

  const preview = async () => {
    const t = text.trim();
    if (!t) return;
    if (offline()) {
      setState({ kind: "error", message: MSG_OFFLINE });
      return;
    }
    setState({ kind: "loading" });
    try {
      const res = await fetch(ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: t.slice(0, MAX_TEXT), unit }),
      });
      const known = (id: string) => nameOf(id) !== undefined;
      let body: unknown;
      if (res.status === 503) {
        // No AI: cardio is simple enough to read here. Anything else needs the model.
        const cardio = parseCardioLog(t, nameOf);
        if (!cardio) {
          setState({ kind: "error", message: MSG_UNAVAILABLE });
          return;
        }
        body = { exercises: cardio };
      } else if (!res.ok) {
        setState({ kind: "error", message: MSG_FAILED });
        return;
      } else {
        body = await res.json();
      }
      const items = parseQuickLog(body, known);
      if (!items) {
        setState({ kind: "error", message: MSG_FAILED });
        return;
      }
      if (items.length === 0) {
        setState({ kind: "error", message: MSG_EMPTY });
        return;
      }
      setState({
        kind: "preview",
        saving: false,
        // Only confident matches are ticked; the rest wait for the user's pick.
        rows: items.map((it) => ({ ...it, pick: it.exercise_id, keep: it.exercise_id !== null && it.confidence === "high", time: "" })),
      });
    } catch {
      setState({ kind: "error", message: offline() ? MSG_OFFLINE : MSG_FAILED });
    }
  };

  const update = (i: number, patch: Partial<Row>) =>
    setState((s) => (s.kind === "preview" ? { ...s, rows: s.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) } : s));

  const confirm = async (rows: Row[]) => {
    const chosen = rows.filter((r) => r.keep && canLog(r)).map((r) => ({ exercise_id: r.pick as string, sets: rowSets(r) }));
    if (chosen.length === 0) return;
    setState({ kind: "preview", rows, saving: true });
    try {
      const ok = await onLog(chosen);
      if (ok === false) {
        setState({ kind: "preview", rows, saving: false, saveError: MSG_SAVE_FAILED });
        return;
      }
      close();
    } catch {
      setState({ kind: "preview", rows, saving: false, saveError: MSG_SAVE_FAILED });
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn-ghost w-full mt-3 py-3 border border-border" onClick={() => setOpen(true)}>
        Quick log
      </button>
    );
  }

  const rows = state.kind === "preview" ? state.rows : null;
  const kept = rows ? rows.filter((r) => r.keep && canLog(r)).length : 0;

  return (
    <section className="card p-3 mt-3 space-y-2" aria-label="Quick log">
      <label className="block">
        <span className="block text-sm font-semibold">Quick log</span>
        <span className="block text-xs text-muted">
          {canSpeak ? "Type or tap the mic and say what you did" : "Type what you did"}, for example bench 3x8 at 60.
        </span>
        <textarea
          className="field mt-2 text-sm"
          rows={2}
          maxLength={MAX_TEXT}
          value={text}
          onChange={(e) => {
            // Typing stops the mic, so later words cannot replace the edit.
            if (rec.current) rec.current.onresult = null;
            rec.current?.stop();
            setText(e.target.value);
            if (state.kind === "error") setState({ kind: "idle" });
          }}
          aria-label="Quick log text"
          placeholder="bench 3x8 at 60, then curls 3x12 at 12"
        />
      </label>

      {canSpeak && (
        <button
          type="button"
          className={`${listening ? "btn-primary" : "btn-ghost border border-border"} w-full py-2 gap-2`}
          aria-pressed={listening}
          onClick={toggleMic}
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
          {listening ? "Listening... tap to stop" : "Speak"}
        </button>
      )}
      {micMsg && (
        <p className="text-sm text-muted" role="status">
          {micMsg}
        </p>
      )}

      {state.kind === "error" && (
        <p className="text-sm text-muted" role="status">
          {state.message}
        </p>
      )}

      {!rows && (
        <div className="flex gap-2">
          <button
            type="button"
            className="btn-primary flex-1 py-2"
            onClick={preview}
            disabled={state.kind === "loading" || text.trim() === ""}
          >
            {state.kind === "loading" ? "Reading..." : "Preview"}
          </button>
          <button type="button" className="btn-ghost flex-1 py-2" onClick={close}>
            Cancel
          </button>
        </div>
      )}

      {rows && state.kind === "preview" && (
        <>
          <ul className="space-y-2" aria-label="Parsed sets">
            {rows.map((r, i) => {
              const options = [r.exercise_id, ...r.alternates].filter((id): id is string => id !== null);
              const label = r.pick ? nameOf(r.pick) ?? r.name : r.name;
              const unsure = r.confidence !== "high" || r.pick === null;
              const cardio = isCardioRow(r);
              const sets = rowSets(r);
              const askTime = cardio && r.pick !== null && (!r.sets.some(isCardioSet) || r.sets.some((s) => isCardioSet(s) && !s.duration_sec));
              return (
                <li key={i} className="rounded-xl border border-border p-2">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1 accent-current"
                      checked={r.keep && canLog(r)}
                      disabled={!canLog(r) || state.saving}
                      onChange={(e) => update(i, { keep: e.target.checked })}
                      aria-label={`Log ${label}`}
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold truncate">{label}</span>
                      <span className="block text-xs text-muted">
                        {sets.length ? setsSummary(sets, unit) : "No reps were given."}
                      </span>
                    </span>
                  </label>
                  {askTime && (
                    <label className="mt-2 block text-xs text-muted">
                      {r.sets.some(isCardioSet) ? "Time (mm:ss), optional" : "Add the time (mm:ss)"}
                      <input
                        className="field mt-1"
                        inputMode="numeric"
                        placeholder="20:00"
                        value={r.time}
                        disabled={state.saving}
                        onChange={(e) => {
                          if (/^[\d:]*$/.test(e.target.value)) update(i, { time: e.target.value });
                        }}
                        aria-label={`Time for ${label}`}
                        aria-invalid={parseDuration(r.time) === null}
                      />
                      {parseDuration(r.time) === null && <span className="mt-1 block">Type the time like 20:00.</span>}
                    </label>
                  )}
                  {unsure && (
                    <div className="mt-2">
                      {options.length > 0 ? (
                        <label className="block text-xs text-muted">
                          {r.pick === null ? `No match for "${r.name}". Did you mean:` : "Did you mean:"}
                          <select
                            className="field mt-1 text-sm"
                            value={r.pick ?? ""}
                            disabled={state.saving}
                            onChange={(e) => update(i, { pick: e.target.value || null, keep: e.target.value !== "" })}
                            aria-label={`Exercise for ${r.name}`}
                          >
                            {r.pick === null && <option value="">Choose an exercise</option>}
                            {options.map((id) => (
                              <option key={id} value={id}>
                                {nameOf(id) ?? id}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <p className="text-xs text-muted">No match for &quot;{r.name}&quot;. Add it with Add exercise instead.</p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {state.saveError && (
            <p className="text-sm text-muted" role="status">
              {state.saveError}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-primary flex-1 py-2"
              onClick={() => confirm(rows)}
              disabled={kept === 0 || state.saving}
            >
              {kept === 1 ? "Log 1 exercise" : `Log ${kept} exercises`}
            </button>
            <button type="button" className="btn-ghost flex-1 py-2" onClick={() => setState({ kind: "idle" })} disabled={state.saving}>
              Edit
            </button>
          </div>
          <button type="button" className="w-full text-sm text-muted py-1" onClick={close} disabled={state.saving}>
            Cancel
          </button>
        </>
      )}
    </section>
  );
}
