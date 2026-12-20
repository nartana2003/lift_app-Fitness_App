"use client";

// The week's Catch up plan, saved on the device and synced (one row per week):
// the suggestions, the swaps, what was added on each day and which parts are in.
// The plan is saved the first time the user adds or picks a swap, so it stays
// put across reloads and devices. A new week starts with no row.
//
// The later change wins for the WHOLE row, as with exercise renames
// (lib/offline/sync.ts): two devices changing the same week offline keep only the
// later device's version (for example one device's Added marks or swap). The
// routines and planned days Catch up writes are their own rows and are not lost;
// only the plan's bookkeeping is. A row never grows past MAX_WEEK_BYTES.
import { db, type CatchUpAddedDay, type CatchUpExtra, type CatchUpWeekData, type OutboxItem, type PlannedDayRow } from "./offline/db";
import { writeAndQueue } from "./offline/sync";
import { cleanCatchUpData, LEGACY_RENAME_TIME, weekTooBig } from "./offline/remote";
import { getOwner } from "./offline/owner";
import { supabaseConfigured } from "./supabase/configured";
import { supabaseBrowser } from "./supabase/client";
import { nextRenameTime } from "./renames";
import { CATCH_UP_ADDED_KEY, CATCH_UP_SUFFIX, isCatchUpRoutine, MAX_SETS, type CatchUpAddition } from "./catchUp";
import type { MuscleGroup } from "./muscles";
import { addParts, applySwaps, swapKey, type Swaps } from "./catchUpSwaps";
import { deleteRoutine, getRoutine, updateRoutine, type Routine } from "./routines";
import { dayKey } from "./planner";
import { getSettings } from "./settings";
import { startOfWeek } from "./stats";
import { getActive } from "./workout";

/** localStorage key that held the swaps before db version 8. */
export const LEGACY_SWAPS_KEY = "lift.catchUpSwaps";

export const emptyWeek = (): CatchUpWeekData => ({ plan: null, swaps: {}, added: {}, done: [] });

/** The first day (YYYY-MM-DD) of the week holding `date`. */
export const weekOf = (date: string, weekStart: 0 | 1) => dayKey(startOfWeek(new Date(`${date}T00:00:00`), weekStart));

/** A day key `n` days after `key`. */
const shift = (key: string, n: number) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const copy = (d: CatchUpWeekData): CatchUpWeekData => JSON.parse(JSON.stringify(d));

/**
 * Change one week's row (made when missing), saved and queued for sync in one
 * transaction. `change` edits the data in place, or returns false to write nothing.
 * A change that would make the row bigger than MAX_WEEK_BYTES is not written.
 */
export async function updateWeek(week: string, change: (data: CatchUpWeekData) => boolean | void) {
  // The key comes from a link on the swap path: only a real day key is stored.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return;
  await writeAndQueue([db.catch_up_weeks], async () => {
    const cur = await db.catch_up_weeks.get(week);
    const data = cur ? copy(cur.data) : emptyWeek();
    if (change(data) === false || weekTooBig(data)) return [];
    const row = { week, data, updated_at: nextRenameTime(cur?.updated_at) };
    await db.catch_up_weeks.put(row);
    return [{ table: "catch_up_weeks", op: "upsert", row: { ...row } }];
  });
}

/** The suggestions as they are saved. */
export type PlanToSave = { trainingDays: string[]; additions: CatchUpAddition[]; unmet?: { muscle: string; sets: number }[] };

/**
 * Puts `plan` in the week. A plan already saved is kept, unless `fresh`: the card
 * planned afresh because nothing was left of the saved one, which is then replaced,
 * with its swaps and Added marks (they name its suggestions). What was added on each
 * day stays: it counts against each day's allowance and tidies the copies. So do the
 * Added marks of a day with such a record, so a part added there is never added again.
 * `reconciled`: the saved plan brought up to date (reconcilePlan); it replaces the
 * saved one and keeps its swaps and Added marks, which still name its suggestions.
 */
function putPlan(d: CatchUpWeekData, plan: PlanToSave, fresh: boolean, reconciled = false): boolean {
  if (d.plan && !fresh && !reconciled) return false;
  if (d.plan && fresh) {
    d.swaps = {};
    d.done = d.done.filter((k) => k.slice(0, 10) in d.added);
  }
  d.plan = {
    trainingDays: [...plan.trainingDays],
    additions: plan.additions.map((a) => ({ exercise_id: a.exercise_id, muscle: a.muscle, date: a.date, sets: a.sets, reason: a.reason, in_routine: a.in_routine, also: [...a.also] })),
    unmet: (plan.unmet ?? []).map((u) => ({ muscle: u.muscle, sets: u.sets })),
  };
  return true;
}

/** Saves the suggestions the first time (or replaces a used-up plan, `fresh`, or an out-of-date one, `reconciled`); otherwise keeps the saved ones. */
export function savePlan(week: string, plan: PlanToSave, fresh = false, reconciled = false) {
  return updateWeek(week, (d) => putPlan(d, plan, fresh, reconciled));
}

const STASH_KEY = "lift.catchUpPlanStash";

/**
 * Keeps the plan on show while the user picks a swap on the Exercises tab (this tab
 * only). Nothing is saved until an exercise is picked, so backing out pins nothing.
 */
export function stashPlan(week: string, plan: PlanToSave, fresh: boolean, reconciled = false) {
  try {
    sessionStorage.setItem(STASH_KEY, JSON.stringify({ week, plan, fresh, reconciled }));
  } catch {
    // Storage can be unavailable; the swap is then saved without the plan.
  }
}

/** Drops a stashed plan: back on the plan without a pick, nothing is to be saved from it. */
export function clearPlanStash() {
  try {
    sessionStorage.removeItem(STASH_KEY);
  } catch {
    // Nothing stashed then.
  }
}

function takeStash(week: string): { plan: PlanToSave; fresh: boolean; reconciled: boolean } | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STASH_KEY) ?? "null");
    sessionStorage.removeItem(STASH_KEY);
    if (!raw || raw.week !== week || !raw.plan) return null;
    const plan = cleanCatchUpData({ plan: raw.plan }).plan;
    return plan ? { plan: plan as PlanToSave, fresh: raw.fresh === true, reconciled: raw.reconciled === true } : null;
  } catch {
    return null;
  }
}

/**
 * Remembers the exercise picked instead of a suggestion, and saves the plan it was
 * picked from (stashPlan) if none is saved yet. Picking the original back removes the swap.
 */
export function saveSwap(week: string, date: string, exerciseId: string, pickedId: string) {
  const key = `${date}|${exerciseId}`;
  const stash = takeStash(week);
  return updateWeek(week, (d) => {
    const planned = stash ? putPlan(d, stash.plan, stash.fresh, stash.reconciled) : false;
    if (pickedId === exerciseId) {
      if (!(key in d.swaps)) return planned;
      delete d.swaps[key];
    } else {
      if (d.swaps[key] === pickedId) return planned;
      d.swaps[key] = pickedId;
    }
  });
}

/** Remembers plan parts as added (addParts keys), so they show as added after a reload too. */
export function markDone(week: string, keys: string[]) {
  return updateWeek(week, (d) => {
    const fresh = keys.filter((k) => !d.done.includes(k));
    if (!fresh.length) return false;
    d.done.push(...fresh);
  });
}

/** Extra sets on exercises already listed, then the new exercises (first reps kept). */
export function mergeExtra(into: readonly CatchUpExtra[], more: readonly CatchUpExtra[]): CatchUpExtra[] {
  const out = into.map((e) => ({ ...e }));
  for (const e of more) {
    const have = out.find((x) => x.exercise_id === e.exercise_id);
    if (have) have.target_sets += e.target_sets;
    else out.push({ ...e });
  }
  return out;
}

/**
 * A routine's exercises with the extra sets on those it has, then the extra exercises it lacks.
 * Extra sets on an exercise the routine no longer has (`plus`) are dropped: they were only
 * ever more of that exercise.
 */
export function copyExercises(base: readonly { exercise_id: string; target_sets: number; target_reps: string }[], extra: readonly CatchUpExtra[]): CatchUpExtra[] {
  const more = new Map(extra.map((e) => [e.exercise_id, e.target_sets]));
  const have = new Set(base.map((e) => e.exercise_id));
  return [
    ...base.map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets + (more.get(e.exercise_id) ?? 0), target_reps: e.target_reps })),
    ...extra.filter((e) => !have.has(e.exercise_id) && !e.plus).map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets, target_reps: e.target_reps })),
  ];
}

/** What a copy depends on in its original: the name and the exercises in order. */
export function routineSig(r: Pick<Routine, "name" | "exercises">): string {
  return JSON.stringify([r.name, r.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])]);
}

/**
 * Remembers what Catch up added on a day and the routine now planned there, in
 * the week of that day. `from` is the routine that was planned there before
 * (null for a free day). A copy of the user's own routine records that routine
 * (base_id, its signature and the exercises added), so it can be rebuilt when
 * the original is edited and tidied away when the week is over. A later copy of
 * a copy carries the earlier sets and record over; if the user had changed that
 * copy themselves, the new one is never rebuilt (no copy_sig), so their change stays.
 * `done`: the plan parts (addParts keys) this add put in, marked added in the same write.
 */
export async function recordAdded(date: string, routineId: string, list: CatchUpExtra[], from: Routine | null, done: string[] = []) {
  const { weekStart } = await getSettings();
  const sets = list.reduce((n, e) => n + e.target_sets, 0);
  const made = await getRoutine(routineId);
  const week = weekOf(date, weekStart);
  const prevRec = from ? (await db.catch_up_weeks.get(week))?.data.added[date] : undefined;
  const original = prevRec?.base_id && from && isCatchUpRoutine(from.name) ? await getRoutine(prevRec.base_id) : from;
  const onBase = new Set((original && !isCatchUpRoutine(original.name) ? original.exercises : []).map((e) => e.exercise_id));
  const mark = list.map((e) => ({ exercise_id: e.exercise_id, target_sets: e.target_sets, target_reps: e.target_reps, ...(onBase.has(e.exercise_id) ? { plus: true } : {}) }));
  await updateWeek(week, (d) => {
    const prev = from && d.added[date]?.routine_id === from.id ? d.added[date] : undefined;
    const entry: CatchUpAddedDay = { routine_id: routineId, sets: (prev?.sets ?? 0) + sets };
    const copySig = made ? routineSig(made) : undefined;
    if (from && !isCatchUpRoutine(from.name)) Object.assign(entry, { base_id: from.id, base_sig: routineSig(from), copy_sig: copySig, extra: mergeExtra([], mark) });
    else if (prev?.base_id && from) {
      Object.assign(entry, { base_id: prev.base_id, base_sig: prev.base_sig, extra: mergeExtra(prev.extra ?? [], mark) });
      if (prev.copy_sig && prev.copy_sig === routineSig(from)) entry.copy_sig = copySig;
    }
    if (!entry.copy_sig) delete entry.copy_sig;
    d.added[date] = entry;
    d.done.push(...done.filter((k, i) => !d.done.includes(k) && done.indexOf(k) === i));
  });
}

/**
 * Whether what Catch up added on `date` still stands: the routine it planned there
 * is still planned there. Clearing or re-planning the day frees its Added marks.
 */
export function addedStands(data: CatchUpWeekData | null | undefined, planned: readonly PlannedDayRow[], date: string): boolean {
  const rec = data?.added[date];
  return !!rec && planned.some((p) => p.date === date && p.status === "planned" && p.routine_id === rec.routine_id);
}

/**
 * Muscles of the saved plan's suggestions that are marked added, on days where that
 * still stands (addedStands). planCatchUp keeps their places among its top muscles.
 */
export function addedMuscles(data: CatchUpWeekData | null | undefined, planned: readonly PlannedDayRow[]): MuscleGroup[] {
  if (!data?.plan) return [];
  const done = new Set(data.done);
  const added = applySwaps(data.plan.additions as CatchUpAddition[], data.swaps).filter((a) => addedStands(data, planned, a.date) && addParts(a).some((p) => done.has(p.key)));
  return [...new Set(added.map((a) => a.muscle))];
}

/**
 * The saved plan as it stands today: days before today, and days trained
 * (a workout logged, or the planned day done, skipped or moved away) drop off.
 * So does a day that is no longer a gym day: not planned any more and not one
 * of the days the plan would pick now (`current`), for example one the user
 * unmarked or moved the session off. null when no plan is saved.
 */
export function livePlan(
  data: CatchUpWeekData | undefined,
  today: string,
  planned: readonly PlannedDayRow[],
  logged: ReadonlyMap<string, unknown>,
  current?: readonly string[],
): { trainingDays: string[]; additions: CatchUpAddition[] } | null {
  if (!data?.plan) return null;
  const gone = new Set([...logged.keys(), ...planned.filter((p) => p.status !== "planned").map((p) => p.date)]);
  const open = new Set([...(current ?? []), ...planned.filter((p) => p.status === "planned").map((p) => p.date)]);
  const keep = (d: string) => d >= today && !gone.has(d) && (!current || open.has(d));
  return {
    trainingDays: data.plan.trainingDays.filter(keep),
    additions: data.plan.additions.filter((a) => keep(a.date)) as CatchUpAddition[],
  };
}

type PlanParts = { trainingDays: string[]; additions: CatchUpAddition[] };

/**
 * The live saved plan (livePlan) brought in line with what is still behind now. `fresh`
 * is the plan made from scratch today: it already counts sets logged since, routines
 * planned and what Catch up added. Suggestions already added (`isDone`) never change.
 * - A muscle trained since (on another day, or by more planned sets) needs less: the
 *   sets still to add for it are trimmed, the latest day first, so it is not overshot.
 * - A muscle that needs more than the saved plan still holds (a day it was on was
 *   missed or skipped) gets the difference from the fresh plan's suggestions for it,
 *   on days the fresh plan uses, never past what the fresh plan puts on that day.
 *   A new day is only used while the plan stays within the fresh plan's day count.
 * Untouched suggestions keep their day and exercise, so swaps and Added marks still
 * apply (a suggestion swapped to the fresh plan's exercise takes its top-up). Days left
 * with nothing on them drop off. `changed` tells whether anything moved; `unmet` is what is still behind
 * that the reconciled plan does not cover.
 */
export function reconcilePlan(
  saved: PlanParts,
  fresh: PlanParts & { unmet: { muscle: MuscleGroup; sets: number }[] },
  isDone: (a: CatchUpAddition) => boolean,
  swaps: Swaps = {},
): PlanParts & { unmet: { muscle: MuscleGroup; sets: number }[]; changed: boolean } {
  let items = saved.additions.map((a) => ({ ...a, also: [...a.also] }));
  const done = new Set(items.filter((a) => isDone(a)));
  const sum = (list: { muscle: string; sets: number }[], m: string) => list.filter((a) => a.muscle === m).reduce((n, a) => n + a.sets, 0);
  const pendingFor = (m: string) => sum(items.filter((a) => !done.has(a)), m);
  const muscles = [...new Set([...items, ...fresh.additions, ...fresh.unmet].map((a) => a.muscle))];
  /** Sets still behind per muscle, beyond what is added and planned already. */
  const need = new Map(muscles.map((m) => [m, sum(fresh.additions, m) + sum(fresh.unmet, m)]));
  let changed = false;

  // Trained since: trim what is still to add, the latest day first.
  for (const m of muscles) {
    let extra = pendingFor(m) - need.get(m)!;
    for (const a of [...items].reverse()) {
      if (extra <= 0) break;
      if (a.muscle !== m || done.has(a)) continue;
      const cut = Math.min(extra, a.sets);
      a.sets -= cut;
      extra -= cut;
      changed = true;
    }
  }
  items = items.filter((a) => a.sets > 0);

  // Missed days: top up from the fresh plan's suggestions for the muscle.
  const days = new Set(saved.trainingDays.filter((d) => items.some((a) => a.date === d)));
  const setsOf = (list: CatchUpAddition[]) => list.reduce((n, a) => n + a.sets, 0);
  const pendingOn = (d: string) => items.filter((a) => a.date === d && !done.has(a));
  const freshOn = (d: string) => fresh.additions.filter((a) => a.date === d);
  for (const m of muscles) {
    let short = Math.min(sum(fresh.additions, m), need.get(m)!) - pendingFor(m);
    for (const f of fresh.additions) {
      if (short <= 0) break;
      if (f.muscle !== m) continue;
      if (!days.has(f.date) && days.size >= fresh.trainingDays.length) continue;
      const room = setsOf(freshOn(f.date)) - setsOf(pendingOn(f.date));
      const twin = items.find((a) => a.date === f.date && (a.exercise_id === f.exercise_id || swaps[swapKey(a.date, a.exercise_id)] === f.exercise_id));
      // Already added there: its Added mark would cover the new sets too.
      if (twin && done.has(twin)) continue;
      // A twin grows no further than the fresh plan's sets for that exercise there, which already keep it
      // within MAX_SETS and, with the routine's own sets, MAX_CATCH_UP_SETS_PER_EXERCISE.
      const gave = Math.min(short, f.sets, room, twin ? Math.min(MAX_SETS, f.sets) - twin.sets : Infinity);
      if (gave <= 0) continue;
      if (twin) twin.sets += gave;
      else {
        // A new exercise only while the day holds no more new ones than the fresh plan gives it.
        const newOn = (list: CatchUpAddition[]) => list.filter((a) => !a.in_routine).length;
        if (!f.in_routine && newOn(pendingOn(f.date)) >= newOn(freshOn(f.date))) continue;
        items.push({ ...f, sets: gave, also: [...f.also] });
      }
      days.add(f.date);
      short -= gave;
      changed = true;
    }
  }

  const trainingDays = [...days].sort();
  const order = new Map(trainingDays.map((d, i) => [d, i]));
  // Stable: saved suggestions keep their order within a day, top-ups follow them.
  const sorted = items.map((a, i) => ({ a, i })).sort((x, y) => order.get(x.a.date)! - order.get(y.a.date)! || x.i - y.i).map((x) => x.a);
  const unmet = muscles.map((m) => ({ muscle: m, sets: need.get(m)! - pendingFor(m) })).filter((u) => u.sets > 0);
  return { trainingDays, additions: sorted, unmet, changed };
}

/**
 * Moves the Catch up data kept before db version 8 (swaps in localStorage,
 * meta "catchUpAdded") into this week's row, then removes the old copies.
 * Only this week's entries are worth keeping. A week made only from them is
 * stamped 1970-01-01, so a week saved on another device always wins over it.
 * It is queued for upload only when it can belong to the account that will
 * upload it (mayQueueAsOwner); otherwise it stays on the device, where a takeover
 * by another account clears it with the rest.
 */
export async function moveLegacyCatchUp(now = new Date()) {
  let old: { week?: unknown; swaps?: unknown } | null = null;
  try {
    old = JSON.parse(localStorage.getItem(LEGACY_SWAPS_KEY) ?? "null");
  } catch {
    old = null;
  }
  const oldAdded = (await db.meta.get(CATCH_UP_ADDED_KEY))?.value;
  if (!old && oldAdded === undefined) return;
  const { weekStart } = await getSettings();
  const week = dayKey(startOfWeek(now, weekStart));
  const swaps = old && old.week === week ? cleanCatchUpData({ swaps: old.swaps }).swaps : {};
  const added = Object.entries(cleanCatchUpData({ added: oldAdded }).added).filter(([d]) => d >= week && d < shift(week, 7));
  const queue = await mayQueueAsOwner();
  await writeAndQueue([db.catch_up_weeks, db.meta], async () => {
    await db.meta.delete(CATCH_UP_ADDED_KEY);
    const cur = await db.catch_up_weeks.get(week);
    const data = cur ? copy(cur.data) : emptyWeek();
    const newSwaps = Object.entries(swaps).filter(([k]) => !(k in data.swaps));
    const newDays = added.filter(([d]) => !data.added[d]);
    if (!newSwaps.length && !newDays.length) return [];
    Object.assign(data.swaps, Object.fromEntries(newSwaps));
    Object.assign(data.added, Object.fromEntries(newDays));
    if (weekTooBig(data)) return [];
    const row = { week, data, updated_at: cur ? nextRenameTime(cur.updated_at) : LEGACY_RENAME_TIME };
    await db.catch_up_weeks.put(row);
    return queue ? [{ table: "catch_up_weeks", op: "upsert", row: { ...row } } as Omit<OutboxItem, "created_at" | "seq">] : [];
  });
  try {
    localStorage.removeItem(LEGACY_SWAPS_KEY);
  } catch {
    // Storage can be unavailable; nothing was read from it then.
  }
}

/**
 * True when an upload queued now is this device's own account's: no account has
 * synced the device yet, sync is off, or the signed-in account owns it. Queuing
 * anything else would hold the device for the previous account (a queued item
 * blocks a takeover) or send its data under another account.
 */
async function mayQueueAsOwner(): Promise<boolean> {
  const owner = await getOwner();
  if (!owner || !supabaseConfigured) return true;
  try {
    const { data } = await supabaseBrowser().auth.getSession();
    return data.session?.user.id === owner;
  } catch {
    return false;
  }
}

/** Recorded copies that `match` picks and that may be changed: still a Catch up copy, with its original still there. */
async function recordedCopies(match: (rec: CatchUpAddedDay, week: string, date: string) => boolean) {
  const out: { week: string; date: string; rec: CatchUpAddedDay & { base_id: string }; copy: Routine; base: Routine }[] = [];
  for (const row of await db.catch_up_weeks.toArray()) {
    for (const [date, rec] of Object.entries(row.data.added)) {
      if (!rec.base_id || rec.base_id === rec.routine_id || !match(rec, row.week, date)) continue;
      const copy = await getRoutine(rec.routine_id);
      // Never touch a routine of the user's own: only a "+ catch up" copy Catch up made.
      if (!copy || copy.source !== "ai" || !isCatchUpRoutine(copy.name)) continue;
      const base = await getRoutine(rec.base_id);
      // The original is gone: the copy is all that is left of it, so it stays.
      if (!base || isCatchUpRoutine(base.name)) continue;
      out.push({ week: row.week, date, rec: rec as CatchUpAddedDay & { base_id: string }, copy, base });
    }
  }
  return out;
}

/**
 * The user edited routine `baseId`: each copy of it still planned on any day from
 * today on (where it was first planned, or a day it was moved to) is rebuilt from
 * the edited routine plus the sets Catch up added. A copy the user changed
 * themselves (it no longer matches copy_sig) is left as they made it.
 * Runs on the device that made the edit only, so two devices never both rebuild.
 */
export async function rebuildCopiesOf(baseId: string, now = new Date()) {
  const today = dayKey(now);
  for (const { week, date, rec, copy, base } of await recordedCopies((r) => r.base_id === baseId && !!r.extra && !!r.copy_sig)) {
    const sig = routineSig(base);
    if (rec.base_sig === sig || routineSig(copy) !== rec.copy_sig) continue;
    const ahead = await db.planned_days.filter((p) => p.routine_id === copy.id && p.status === "planned" && p.date >= today).count();
    if (!ahead) continue;
    await updateRoutine(copy.id, { name: `${base.name}${CATCH_UP_SUFFIX}`, exercises: copyExercises(base.exercises, rec.extra ?? []), favorite: false });
    const rebuilt = await getRoutine(copy.id);
    await updateWeek(week, (d) => {
      const e = d.added[date];
      if (!e || e.routine_id !== copy.id || !rebuilt) return false;
      e.base_sig = sig;
      e.copy_sig = routineSig(rebuilt);
    });
  }
}

/**
 * Once a week is over, each of its days still planned (never trained, skipped or
 * moved) with a recorded copy points back to the original routine. A day moved
 * into a later week is left as it is. The copy is deleted once no day uses it any
 * more; a day trained, skipped or moved with it keeps it, since that day's row
 * names it (narrowed on purpose: those rows are never rewritten, so a device with
 * a stale copy of them can never overwrite them). Logged workouts are never
 * touched. A copy the workout in progress was started from stays for now. Old
 * copies with no record are left alone.
 */
export async function tidyCopies(now = new Date()) {
  const today = dayKey(now);
  const active = await getActive();
  for (const { week, copy, base } of await recordedCopies((_, week) => shift(week, 7) <= today)) {
    if (active?.routine_id === copy.id) continue;
    const end = shift(week, 7);
    await writeAndQueue([db.planned_days], async () => {
      const days = await db.planned_days.filter((p) => p.routine_id === copy.id && p.status === "planned" && p.date < end).toArray();
      const back = days.map((p) => ({ ...p, routine_id: base.id }));
      await db.planned_days.bulkPut(back);
      return back.map((row) => ({ table: "planned_days" as const, op: "upsert" as const, row }));
    });
    if ((await db.planned_days.filter((p) => p.routine_id === copy.id).count()) === 0) await deleteRoutine(copy.id);
  }
}

/**
 * Whether the copies may be tidied now: right after a pull brought this device up
 * to date (`pulled`), or when it does not sync with an account (sync off, or no
 * account has synced it). A device that syncs waits for a pull, so it never
 * rewrites a day from a stale copy (another device may have trained it).
 */
async function mayTidy(pulled: boolean): Promise<boolean> {
  return pulled || !supabaseConfigured || !(await getOwner());
}

let running: Promise<void> = Promise.resolve();

/**
 * At app start and after each pull: move the old browser-only data in, then tidy
 * the copies of weeks that are over (see mayTidy). Calls run one after another.
 * Never rejects.
 */
export function tidyCatchUp(now = new Date(), pulled = false): Promise<void> {
  running = running
    .then(() => moveLegacyCatchUp(now))
    .then(async () => {
      if (await mayTidy(pulled)) await tidyCopies(now);
    })
    .catch(() => undefined);
  return running;
}
