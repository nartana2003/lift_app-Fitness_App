"use client";

import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { catchUpWeekFromRemote, classifySyncError, customExerciseFromRemote, deletedCustomExerciseIds, foodSettingsFromRemote, isMissingAiGuess, isMissingDeletedAt, isMissingTable, isNewerRename, isPerExercise, isTransientServerError, mealFromRemote, mediaFromRemote, nextTargetFromRemote, obsoleteDeadLetters, measurementFromRemote, outboxChildren, renameFromRemote, splitPlannedDays, plannedDayFromRemote, routineExerciseFromRemote, routineFromRemote, toRemoteRow, userFoodFromRemote } from "./remote";
import { db, FOOD_SETTINGS_ID, type OutboxItem, type SetRow, type SyncTable, type WorkoutExerciseRow, type WorkoutRow } from "./db";

import Dexie from "dexie";
import { claimOwner, OWNER_KEY } from "./owner";
import { reportFailure } from "../monitoring/report";

/*
 * Sync policy (BLK-02):
 * - Local first: every write lands in Dexie, then the outbox uploads it in order.
 * - Last write wins per row: the most recent upload of an id is what the
 *   server keeps; a pull overwrites local rows only while the outbox is empty.
 *   The whole row is uploaded, so a device with a stale copy of a planned day can
 *   overwrite another device's change to it, its own reminder time included.
 * - Deletes: a delete made on this device is queued and sent. A delete made on
 *   another device removes local workouts in the pulled window, and the
 *   exercises and sets of the workouts that are in the response (pull), but not
 *   planned days, routines or measurements (pullTables is upsert only; there
 *   are no server tombstones). Custom exercises are the exception: a delete is
 *   sent as a soft delete (exercises.deleted_at, migration 0010, see send), so
 *   finished workouts still point at a real row, and pullTables removes the
 *   exercise on every device. An upsert sends deleted_at null (last write wins).
 *   Before 0010 flush falls back to the hard delete; if the server refuses it
 *   (23503, the exercise is in a finished workout) the delete is dead-lettered
 *   and re-sent on every app start (retryDeadLetters) until 0010 is applied.
 * - A row the server rejects for good (see classifySyncError) is moved to the
 *   dead-letter list in meta (DEAD_LETTER_KEY) with its queued children, so it
 *   never blocks the rest of the queue. Network/auth/server errors are retried
 *   (coded ones at most MAX_CODED_RETRIES times per session). The local rows of
 *   a dead letter are kept (pull never deletes them) and the banner shows the
 *   count. The list keeps the newest MAX_DEAD_LETTERS entries. Profile > Sync
 *   (components/SyncCard.tsx) lists them with Resend and Dismiss (BLK-04).
 * - A dead letter is dropped when its row is deleted on this device or a newer
 *   write of the same row is queued (obsoleteDeadLetters): deleting a workout or
 *   routine also drops its children's letters. Transient server errors (5xx,
 *   timeouts) never count towards the coded retry cap.
 * - The device belongs to the first account that syncs it (owner.ts); another
 *   account signed in on the same browser is refused.
 * - Exercise renames (exercise_renames, migration 0006) are the exception to
 *   "last upload wins": each row carries the time of the change, the server
 *   keeps the later one (trigger) and pullTables merges row by row the same
 *   way. A reset is a row with no name, never a delete, so it syncs too.
 *   On a tie the server row wins (server and pull alike). Renames depend on no
 *   other row, so they never hold the rest back: when a rename upload fails and
 *   will be retried (the server has no such table yet, app deployed before 0006,
 *   or any retryable error), flush leaves the renames queued and sends
 *   everything else, and pull and pullTables still run. A dismissed rename
 *   letter is not kept in DISMISSED_KEY (it protects no workout).
 * - Exercise pictures and video links (exercise_media, migration 0007) follow
 *   exactly the same rules as renames (isPerExercise): later change wins, a
 *   removal is a row with nothing in it, and a server without 0007 leaves them
 *   queued without holding back anything else (renames included).
 * - The week's Catch up plan (catch_up_weeks, migration 0009, one row per
 *   week) follows the same rules too: later change wins, never deleted, and a
 *   server without 0009 leaves it queued without holding back anything else.
 * - Next workout targets (next_targets, migration 0012, one row per exercise)
 *   follow the same rules: later change wins, a clear is a row with no target,
 *   and a server without 0012 leaves them queued without holding back anything.
 * - The food log (meals, foods and food_settings, migration 0013) follows the
 *   same rules: later change wins, a deleted meal or food is a row with
 *   deleted_at set, and a server without 0013 leaves them queued without holding
 *   back anything. pullFood brings them down on its own, after the rest. A server
 *   without meals.ai_guess (0015) leaves the meals queued from the first one that
 *   has a guess, so the guess is never lost, and is still pulled from.
 */

const now = () => new Date().toISOString();

/** meta key: outbox items the server rejected permanently (newest last, capped). */
export const DEAD_LETTER_KEY = "outbox:dead";
export const MAX_DEAD_LETTERS = 200;

export type DeadLetter = {
  table: SyncTable;
  op: "upsert" | "delete";
  row: Record<string, unknown>;
  code: string;
  message: string;
  at: string;
  /** Times this item has been dead-lettered (1 on the first rejection). */
  tries?: number;
  /** Unique per letter (BLK-04), so two letters for one row in the same ms get distinct keys. Absent on older letters. */
  id?: string;
};

/**
 * meta key (BLK-04): dismissed dead letters, ids only. The rows they name were
 * never uploaded, so pull keeps their workouts and an account takeover counts
 * them as unsent. An entry goes when its row (or its parent) is deleted here.
 */
export const DISMISSED_KEY = "outbox:dismissed";
/** meta key (BLK-04): recent deletes made on this device ({table, id}), newest last. */
export const RECENT_DELETES_KEY = "outbox:deleted";
const MAX_RECENT_DELETES = 1000;

type Letterish = { table: SyncTable; op: "upsert" | "delete"; row: Record<string, unknown> };

const isLetterish = (d: unknown): d is Letterish => {
  if (!d || typeof d !== "object") return false;
  const x = d as Partial<Letterish>;
  return typeof x.table === "string" && (x.op === "upsert" || x.op === "delete") && !!x.row && typeof x.row === "object";
};

/**
 * The usable dead letters in a stored meta value: any object with a `row`
 * object. Corrupt entries (null, numbers, no row) are dropped. Older letters
 * without table/op are kept as they were (they still count and can be dismissed).
 */
export function validDeadLetters(v: unknown): DeadLetter[] {
  return Array.isArray(v)
    ? (v.filter((d) => !!d && typeof d === "object" && !!(d as DeadLetter).row && typeof (d as DeadLetter).row === "object") as DeadLetter[])
    : [];
}

/** Only the id fields a dismissed letter needs to protect its workout. */
const idsOnly = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const k of ["id", "workout_id", "workout_exercise_id", "routine_id", "set_id"]) if (row[k] !== undefined) out[k] = row[k];
  return out;
};

async function dismissedRows(): Promise<Letterish[]> {
  const v = (await db.meta.get(DISMISSED_KEY))?.value;
  return Array.isArray(v) ? v.filter(isLetterish) : [];
}

async function recentDeletes(): Promise<Letterish[]> {
  const v = (await db.meta.get(RECENT_DELETES_KEY))?.value;
  return Array.isArray(v) ? v.filter(isLetterish) : [];
}

let letterSeq = 0;
const newLetterId = () => `${Date.now().toString(36)}-${(letterSeq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Run `fn` after the current transaction commits (never when it aborts), or
 * right away outside a transaction.
 */
function afterCommit(fn: () => void) {
  let t = Dexie.currentTransaction;
  if (!t) return fn();
  while (t.parent) t = t.parent;
  t.on("complete", () => void setTimeout(fn, 0));
}

/** A dead letter is re-sent at most this many times in total (retryDeadLetters). */
export const MAX_DEAD_LETTER_TRIES = 5;

/**
 * Queue local writes (already applied to Dexie) for upload. Inside a Dexie
 * transaction that includes db.outbox, the items join it (write + queue commit
 * together) and the upload starts after the transaction.
 */
export async function enqueue(items: Omit<OutboxItem, "created_at" | "seq">[]) {
  await db.outbox.bulkAdd(items.map((i) => ({ ...i, created_at: now() })));
  if (Dexie.currentTransaction) {
    afterCommit(() => void dropDeadLettersFor(items).catch(() => 0));
    setTimeout(() => void flush(), 0);
  } else {
    await dropDeadLettersFor(items).catch(() => 0);
    void flush();
  }
}

/**
 * Write to Dexie and queue the outbox items in ONE transaction, so a pull can
 * never land between the local write and its queue entry. `write` returns the
 * items to queue.
 */
export async function writeAndQueue(
  tables: Dexie.Table[],
  write: () => Promise<Omit<OutboxItem, "created_at" | "seq">[]>,
): Promise<void> {
  const queued = await db.transaction("rw", [...tables, db.outbox], async () => {
    const items = await write();
    if (items.length) await db.outbox.bulkAdd(items.map((i) => ({ ...i, created_at: now() })));
    return items;
  });
  if (!queued.length) return;
  // Called inside an outer transaction: upload only after it (flush must not run in its scope).
  if (Dexie.currentTransaction) {
    afterCommit(() => void dropDeadLettersFor(queued).catch(() => 0));
    setTimeout(() => void flush(), 0);
  } else {
    await dropDeadLettersFor(queued).catch(() => 0);
    void flush();
  }
}

/**
 * Drop dead letters (and dismissed entries) made obsolete by `items` (deletes
 * of the same row or of a parent, newer upserts of the same row), and record
 * the deletes in RECENT_DELETES_KEY. `known` carries local child ids read
 * before the local rows were deleted. Runs in its own transaction on meta, so
 * it must not be awaited inside a transaction that does not include db.meta.
 */
async function dropDeadLettersFor(
  items: readonly { table: SyncTable; op: "upsert" | "delete"; row: Record<string, unknown> }[],
  known: { workoutExerciseIds?: Iterable<string>; setIds?: Iterable<string> } = {},
): Promise<number> {
  if (!items.length) return 0;
  return db.transaction("rw", db.meta, async () => {
    const dels = items.filter((i) => i.op === "delete" && (typeof i.row?.id === "string" || typeof i.row?.id === "number"));
    if (dels.length) {
      const seen = new Set(dels.map((i) => `${i.table}\u0000${String(i.row.id)}`));
      const prev = (await recentDeletes()).filter((d) => !seen.has(`${d.table}\u0000${String(d.row.id)}`));
      const next = [...prev, ...dels.map((i) => ({ table: i.table, op: "delete" as const, row: { id: i.row.id } }))];
      await db.meta.put({ key: RECENT_DELETES_KEY, value: next.slice(-MAX_RECENT_DELETES) });
    }
    const dismissed = await dismissedRows();
    if (dismissed.length) {
      const goneD = obsoleteDeadLetters(dismissed, items, known);
      if (goneD.size) await db.meta.put({ key: DISMISSED_KEY, value: dismissed.filter((d) => !goneD.has(d)) });
    }
    const list = await deadLetters();
    if (!list.length) return 0;
    const gone = obsoleteDeadLetters(list, items, known);
    if (gone.size) await db.meta.put({ key: DEAD_LETTER_KEY, value: list.filter((d) => !gone.has(d)) });
    return gone.size;
  });
}

/** Local store for each synced table (personal_records has none). */
const LOCAL_TABLES: Partial<Record<SyncTable, Dexie.Table>> = {
  workouts: db.workouts,
  workout_exercises: db.workout_exercises,
  sets: db.sets,
  measurements: db.measurements,
  exercises: db.custom_exercises,
  routines: db.routines,
  routine_exercises: db.routine_exercises,
  planned_days: db.planned_days,
};
const LOCAL_TABLE_LIST = Object.values(LOCAL_TABLES) as Dexie.Table[];

/**
 * Upsert letters whose row was deleted on this device: a recorded delete of the
 * row or of its parent (RECENT_DELETES_KEY) AND no local row any more. Re-sending
 * them would resurrect the row on the server. A letter whose row never existed
 * locally and has no recorded delete is NOT treated as gone (it may be data
 * only the outbox holds). Must run in a transaction with meta and LOCAL_TABLE_LIST.
 */
async function deletedLocally(letters: readonly DeadLetter[]): Promise<Set<DeadLetter>> {
  const out = new Set<DeadLetter>();
  const dels = await recentDeletes();
  if (!dels.length) return out;
  const cand = obsoleteDeadLetters(letters.filter((d) => d.op === "upsert"), dels);
  for (const d of cand) {
    const t = LOCAL_TABLES[d.table];
    const id = d.row.id;
    if (t && (typeof id === "string" || typeof id === "number") && (await t.get(id as string)) !== undefined) continue;
    out.add(d);
  }
  return out;
}

let flushing: Promise<number> | null = null;
let flushAgain = false;

async function deadLetter(items: OutboxItem[], error: { code?: unknown; message?: unknown }) {
  const code = typeof error.code === "string" ? error.code : "";
  const tables = new Set<SyncTable>();
  await db.transaction("rw", db.outbox, db.meta, async () => {
    const list = await deadLetters();
    // A newer write of the same row (or a delete of its parent) queued while
    // this one was in flight supersedes it: no letter, the newer item is sent.
    const moving = new Set(items.map((i) => i.seq));
    const remaining = (await db.outbox.toArray()).filter((i) => !moving.has(i.seq));
    const superseded = obsoleteDeadLetters(items, remaining);
    for (const i of items) {
      if (superseded.has(i)) continue;
      tables.add(i.table);
      list.push({
        id: newLetterId(),
        table: i.table,
        op: i.op,
        row: i.row,
        code,
        message: typeof error.message === "string" ? error.message.slice(0, 300) : "",
        at: now(),
        tries: (i.retries ?? 0) + 1,
      });
    }
    await db.meta.put({ key: DEAD_LETTER_KEY, value: list.slice(-MAX_DEAD_LETTERS) });
    // Letters pushed out by the cap: this device still has the only copy, so pull must keep those workouts.
    const pushedOut = list.slice(0, -MAX_DEAD_LETTERS).filter((d) => d.op === "upsert" && WORKOUT_TABLES.includes(d.table));
    if (pushedOut.length) await db.meta.put({ key: DISMISSED_KEY, value: [...(await dismissedRows()), ...pushedOut.map((d) => ({ table: d.table, op: d.op, row: idsOnly(d.row) }))] });
    await db.outbox.bulkDelete(items.map((i) => i.seq!));
  });
  // Table and code only: error.message and the row can hold the user's data.
  for (const table of tables) reportFailure("sync", { table, code: code || "none" });
}

/**
 * Local workouts with a dead-lettered row (the workout, one of its exercises
 * or sets): the server never got them, so a pull must not delete them.
 */
async function deadLetterWorkoutIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  const weIds: string[] = [];
  // Dismissed letters stay protected: their rows were never uploaded either.
  for (const d of [...(await deadLetters()), ...(await dismissedRows())]) {
    if (d.op !== "upsert") continue;
    if (d.table === "workouts" && typeof d.row.id === "string") ids.add(d.row.id);
    if (d.table === "workout_exercises" && typeof d.row.workout_id === "string") ids.add(d.row.workout_id);
    if (d.table === "sets" && typeof d.row.workout_exercise_id === "string") weIds.push(d.row.workout_exercise_id);
  }
  if (weIds.length) for (const we of await db.workout_exercises.bulkGet(weIds)) if (we) ids.add(we.workout_id);
  return ids;
}

/**
 * A delete of one of the user's own exercises. Before migration 0010 the
 * server refused it while a finished workout used the exercise (23503); flush
 * now sends it as a soft delete, so it is always worth another try.
 */
const isExerciseDelete = (d: Pick<DeadLetter, "table" | "op">) => d.table === "exercises" && d.op === "delete";

/**
 * Re-queue dead letters (in their original order, so parents go before their
 * children). 42703 / PGRST204 / 23503 usually mean the app was deployed before
 * migration 0002 was applied, not that the row is bad, so they are worth
 * another try. An item that has been rejected MAX_DEAD_LETTER_TRIES times stays
 * in the list and is not re-sent, except an exercise delete (isExerciseDelete),
 * which is re-sent on every app start until migration 0010 lets it through.
 * Returns how many were re-queued.
 */
export async function retryDeadLetters(): Promise<number> {
  // Nothing stored: no write transaction at all (this runs on every app start).
  if (!(await deadLetters()).length) return 0;
  const n = await db.transaction("rw", [db.outbox, db.meta, ...LOCAL_TABLE_LIST], async () => {
    // A letter superseded by a queued delete (of it or its parent) or a newer
    // upsert of the same row is dropped, never re-sent over the newer write.
    // So is one whose row was deleted on this device (deletedLocally).
    const all = await deadLetters();
    if (!all.length) return 0;
    const gone = obsoleteDeadLetters(all, await db.outbox.toArray());
    for (const d of await deletedLocally(all)) gone.add(d);
    const list = all.filter((d) => !gone.has(d));
    const retry = (d: DeadLetter) => (d.tries ?? 1) < MAX_DEAD_LETTER_TRIES || isExerciseDelete(d);
    const again = list.filter(retry);
    if (!again.length) {
      if (gone.size) await db.meta.put({ key: DEAD_LETTER_KEY, value: list });
      return 0;
    }
    await db.outbox.bulkAdd(again.map((d) => ({ table: d.table, op: d.op, row: d.row, created_at: now(), retries: d.tries ?? 1 })));
    await db.meta.put({ key: DEAD_LETTER_KEY, value: list.filter((d) => !retry(d)) });
    return again.length;
  });
  if (n) void flush();
  return n;
}

/** Items the server rejected permanently (kept for support/debugging). */
export async function deadLetters(): Promise<DeadLetter[]> {
  return validDeadLetters((await db.meta.get(DEAD_LETTER_KEY))?.value);
}

/** Stable id of a dead letter for the Profile > Sync list (table, op, row id, time, plus the letter id when present). */
export function deadLetterKey(d: Pick<DeadLetter, "table" | "op" | "row" | "at"> & { id?: string }): string {
  if (!d || typeof d !== "object") return "";
  const base = [d.table, d.op, String(d.row?.id ?? d.row?.exercise_id ?? d.row?.week ?? ""), d.at].join("|");
  return typeof d.id === "string" && d.id ? `${base}|${d.id}` : base;
}

const pick = (list: DeadLetter[], keys?: readonly string[]) => {
  if (!keys) return { chosen: list, rest: [] as DeadLetter[] };
  const want = new Set(keys);
  return { chosen: list.filter((d) => want.has(deadLetterKey(d))), rest: list.filter((d) => !want.has(deadLetterKey(d))) };
};

/**
 * User-initiated re-send (Profile > Sync): queue the chosen dead letters (all
 * when `keys` is omitted) in their original order, even past
 * MAX_DEAD_LETTER_TRIES, and remove them from the list. Letters made obsolete
 * by newer queued writes are dropped instead of sent. Returns how many were queued.
 */
export async function resendDeadLetters(keys?: readonly string[]): Promise<number> {
  const n = await db.transaction("rw", [db.outbox, db.meta, ...LOCAL_TABLE_LIST], async () => {
    const { chosen, rest } = pick(await deadLetters(), keys);
    if (!chosen.length) return 0;
    const gone = obsoleteDeadLetters(chosen, await db.outbox.toArray());
    for (const d of await deletedLocally(chosen)) gone.add(d);
    const send = chosen.filter((d) => !gone.has(d));
    if (send.length) await db.outbox.bulkAdd(send.map((d) => ({ table: d.table, op: d.op, row: d.row, created_at: now(), retries: d.tries ?? 1 })));
    await db.meta.put({ key: DEAD_LETTER_KEY, value: rest });
    return send.length;
  });
  if (n) void flush();
  return n;
}

/**
 * Forget the chosen dead letters (all when `keys` is omitted): they are never
 * re-sent and the banner count drops. The local rows are not touched and stay
 * protected: their ids go to DISMISSED_KEY, so a pull never deletes their
 * workout and another account cannot take the device over while they exist.
 */
export async function dismissDeadLetters(keys?: readonly string[]): Promise<number> {
  return db.transaction("rw", db.meta, async () => {
    const raw = (await db.meta.get(DEAD_LETTER_KEY))?.value;
    const all = await deadLetters();
    const { chosen, rest } = pick(all, keys);
    const junk = Array.isArray(raw) && raw.length !== all.length;
    if (chosen.length || junk) await db.meta.put({ key: DEAD_LETTER_KEY, value: rest });
    // A rename or picture protects no workout and has no id to match a later write: keeping
    // it would count as unsent forever and block an account takeover, so it is just dropped.
    // A meal or a food has an id and is the only copy of what was logged, so it stays protected.
    const keep = chosen.filter((d) => d.op === "upsert" && (!isPerExercise(d.table) || d.table === "meals" || d.table === "foods")).map((d) => ({ table: d.table, op: "upsert" as const, row: idsOnly(d.row) }));
    if (keep.length) await db.meta.put({ key: DISMISSED_KEY, value: [...(await dismissedRows()), ...keep] });
    return chosen.length;
  });
}

/** How many dismissed rows are kept protected on this device (Profile > Sync). */
export async function dismissedCount(): Promise<number> {
  return (await dismissedRows()).length;
}

/**
 * Retry cap for errors that carry a code but are not classed permanent (e.g.
 * 42501 row-level security, PGRST301 expired token): after this many failed
 * passes in one session the item is dead-lettered so it cannot block the queue
 * forever. Errors without a code (network) are retried without limit.
 */
export const MAX_CODED_RETRIES = 20;
/**
 * Transient server errors (5xx, timeouts; isTransientServerError) do not count
 * towards MAX_CODED_RETRIES, but after this many failed passes in one session
 * the item is dead-lettered (with its code or HTTP status) so a server that
 * keeps failing one row cannot block the queue forever.
 */
export const MAX_TRANSIENT_RETRIES = 200;
const attempts = new Map<number, number>();

const RENAMES: SyncTable = "exercise_renames";
const MEDIA: SyncTable = "exercise_media";
const CATCH_UP: SyncTable = "catch_up_weeks";
const NEXT_TARGETS: SyncTable = "next_targets";

/**
 * Queued items a pull must wait for. Renames and pictures are left out: they
 * touch no pulled row except their own, which pullTables merges by change
 * time, and before migration 0006 / 0007 they stay queued (flushOnce), which
 * must not stop pulls for good.
 */
const unsentForPull = () => db.outbox.filter((i) => !isPerExercise(i.table)).count();

/**
 * Workout, exercise and set writes (deletes too) the server has accepted from
 * here, counted in meta so every open tab shares it. When it moves while a pull
 * request is in flight, the response may predate one of them, so pull asks
 * again instead of applying it.
 */
export const WORKOUT_SENDS_KEY = "outbox:workout_sends";
const workoutSends = async () => Number((await db.meta.get(WORKOUT_SENDS_KEY))?.value) || 0;
const WORKOUT_TABLES: readonly SyncTable[] = ["workouts", "workout_exercises", "sets"];

/** planned_days / workouts pointing at a routine deleted on this device: send no link (FK). */
async function guardForeignKeys(table: SyncTable, row: Record<string, unknown>): Promise<Record<string, unknown>> {
  if ((table === "planned_days" || table === "workouts") && typeof row.routine_id === "string" && row.routine_id) {
    if (!(await db.routines.get(row.routine_id))) return { ...row, routine_id: null };
  }
  return row;
}

type SendResult = { error: { code?: string; message?: string } | null; status?: number };

/**
 * Send one queued item. A user's own exercise is never deleted on the server
 * (migration 0010): finished workouts keep pointing at it (foreign key), so a
 * queued delete sets its deleted_at and pull removes it on every device. A
 * server without 0010 gets the hard delete and upserts without the column.
 */
async function send(supabase: Client, item: OutboxItem, row: Record<string, unknown>): Promise<SendResult> {
  const q = () => supabase.from(item.table);
  const id = item.row.id as string;
  if (item.table === "exercises" && item.op === "upsert") {
    const res = await q().upsert(row);
    if (!isMissingDeletedAt(res.error)) return res;
    const old = { ...row };
    delete old.deleted_at;
    return q().upsert(old);
  }
  if (item.table === "exercises") {
    const res = await q().update({ deleted_at: item.created_at || now() }).eq("id", id);
    return isMissingDeletedAt(res.error) ? q().delete().eq("id", id) : res;
  }
  return item.op === "upsert" ? q().upsert(row) : q().delete().eq("id", id);
}

async function flushOnce(): Promise<number> {
  if (!supabaseConfigured) return 0;
  if (typeof navigator !== "undefined" && !navigator.onLine) return 0;
  const supabase = supabaseBrowser();
  const { data } = await supabase.auth.getSession();
  if (!data.session) return 0;

  const uid = data.session.user.id;
  if (!(await claimOwner(uid))) return 0;
  let sent = 0;
  // A per-exercise table (renames, pictures) is added when one of its uploads
  // fails and will be retried (no such table yet, migration 0006 / 0007 not
  // applied, or any retryable error): its rows stay queued, in order, for a
  // later pass, and the rest is still sent. A missing table is not counted
  // towards the retry caps, so those rows are never dead-lettered.
  const skipped = new Set<SyncTable>();
  for (;;) {
    const item = skipped.size
      ? await db.outbox.orderBy("seq").filter((i) => !skipped.has(i.table)).first()
      : await db.outbox.orderBy("seq").first();
    if (!item) break;
    // A user's own exercises are rows in the shared `exercises` table, owned by them.
    // toRemoteRow also makes planned_days.was_marked and routines.split_day_id explicit.
    const row = await guardForeignKeys(item.table, toRemoteRow(item.table, item.row, uid));
    const { error, status } = await send(supabase, item, row);
    if (error) {
      if ((isPerExercise(item.table) && isMissingTable(error, status)) || (item.table === "meals" && isMissingAiGuess(error))) {
        skipped.add(item.table);
        continue;
      }
      // Transient server errors (5xx, timeouts) get a much higher cap.
      const transient = isTransientServerError(error, status);
      const coded = typeof error.code === "string" && error.code !== "" && !transient;
      const tries = (attempts.get(item.seq!) ?? 0) + 1;
      attempts.set(item.seq!, tries);
      if (classifySyncError(error) === "permanent" || (coded && tries >= MAX_CODED_RETRIES) || (transient && tries >= MAX_TRANSIENT_RETRIES)) {
        console.warn("sync rejected, moved to dead letters", item.table, error.code);
        const children = outboxChildren(item, await db.outbox.orderBy("seq").toArray());
        const code = typeof error.code === "string" && error.code ? error.code : typeof status === "number" && status >= 500 ? `HTTP ${status}` : error.code;
        await deadLetter([item, ...children], { code, message: error.message });
        attempts.delete(item.seq!);
        continue;
      }
      console.warn("sync failed, will retry", item.table, error.message);
      // Nothing depends on a rename or picture: hold back only that table (kept in order) for this pass.
      if (isPerExercise(item.table)) {
        skipped.add(item.table);
        continue;
      }
      break;
    }
    attempts.delete(item.seq!);
    // Together, so a pull sees either the queued item or the new count.
    await db.transaction("rw", db.outbox, db.meta, async () => {
      if (WORKOUT_TABLES.includes(item.table)) await db.meta.put({ key: WORKOUT_SENDS_KEY, value: (await workoutSends()) + 1 });
      await db.outbox.delete(item.seq!);
    });
    // A delete reached the server: its own and its children's dead letters are moot.
    if (item.op === "delete") await dropDeadLettersFor([item]).catch(() => 0);
    sent++;
  }
  if (sent) window.dispatchEvent(new CustomEvent("lift:synced", { detail: sent }));
  return sent;
}

/**
 * Push the outbox in order. Upserts use client-generated UUIDs, so re-sending
 * after a dropped connection never creates duplicates. Never rejects. An
 * enqueue during a pass starts one more pass afterwards.
 */
export function flush(): Promise<number> {
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushAgain = false;
  flushing = flushOnce()
    .catch((e: unknown) => {
      console.warn("sync pass failed, will retry", e instanceof Error ? e.message : "");
      return 0;
    })
    .finally(() => {
      flushing = null;
      if (flushAgain) {
        flushAgain = false;
        setTimeout(() => void flush(), 0);
      }
    });
  return flushing;
}

export async function pendingCount() {
  return db.outbox.count();
}

const SET_COLUMNS = "id, workout_exercise_id, set_no, reps, weight, is_warmup, rir, completed_at";

/** The server has no cardio columns yet (migration 0008 not applied): undefined column, or a message naming one. */
export function isMissingCardioColumn(error: { code?: unknown; message?: unknown } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "42703" || (typeof error.message === "string" && /duration_sec|distance_km/.test(error.message));
}

/**
 * A pulled set as stored locally: numeric columns as numbers, and the cardio
 * fields kept only when the set has one (strength sets stay as before).
 */
export function setFromRemote(s: SetRow): SetRow {
  const { duration_sec, distance_km, ...rest } = s;
  const d = duration_sec == null ? 0 : Number(duration_sec) || 0;
  const km = distance_km == null ? 0 : Number(distance_km) || 0;
  return { ...rest, weight: Number(rest.weight), ...(d > 0 || km > 0 ? { duration_sec: d || null, distance_km: km || null } : {}) };
}

/** Pull the user's recent history from Supabase into the local store. */
export async function pull(days = 365): Promise<void> {
  if (!supabaseConfigured || !navigator.onLine) return;
  await flush(); // never overwrite unsent local edits
  if ((await unsentForPull()) > 0) return;

  const supabase = supabaseBrowser();
  const { data: auth } = await supabase.auth.getSession();
  const uid = auth.session?.user.id;
  if (!uid || !(await claimOwner(uid))) return;
  const since = new Date(Date.now() - days * 864e5).toISOString();
  // Workouts started after this moment cannot be in the response: never delete them.
  const fetchStart = now();
  const sendsAtStart = await workoutSends();
  const fetchWorkouts = (setColumns: string) =>
    supabase
      .from("workouts")
      .select(`id, started_at, ended_at, notes, routine_id, workout_exercises(id, workout_id, exercise_id, position, sets(${setColumns}))`)
      .gte("started_at", since)
      .order("started_at", { ascending: false });
  // Cardio time and distance (migration 0008); a server without those columns still returns the rest.
  let { data, error } = await fetchWorkouts(`${SET_COLUMNS}, duration_sec, distance_km`);
  // Only a missing column means that; any other error leaves the local rows as they are.
  if (isMissingCardioColumn(error)) ({ data, error } = await fetchWorkouts(SET_COLUMNS));
  if (error || !data) return;

  type Pulled = WorkoutRow & { workout_exercises: (WorkoutExerciseRow & { sets: SetRow[] })[] };
  const ws: WorkoutRow[] = [];
  const wes: WorkoutExerciseRow[] = [];
  const ss: SetRow[] = [];
  for (const w of data as Pulled[]) {
    const { workout_exercises, ...wr } = w;
    ws.push(wr);
    for (const we of workout_exercises) {
      const { sets, ...wer } = we;
      wes.push(wer);
      ss.push(...sets.map(setFromRemote));
    }
  }
  const applied = await db.transaction("rw", [db.workouts, db.workout_exercises, db.sets, db.outbox, db.meta], async () => {
    // Re-check inside the transaction: a workout may have been saved and queued
    // while the request was in flight. Any queued item means local is ahead.
    if ((await unsentForPull()) > 0) return false;
    // Another account took the device over while the request was in flight.
    if ((await db.meta.get(OWNER_KEY))?.value !== uid) return false;
    // Something was uploaded meanwhile: the response may lack a new row or still hold a deleted one.
    if ((await workoutSends()) !== sendsAtStart) return "again";
    const local = await db.workouts.where("started_at").aboveOrEqual(since).toArray();
    const remote = new Set(ws.map((w) => w.id));
    // Never delete: workouts the server rejected (dead letters: the only copy is
    // here), and workouts finished while the request was in flight.
    const keep = await deadLetterWorkoutIds();
    const removed = local
      .filter((w) => !remote.has(w.id) && !keep.has(w.id) && (w.ended_at ?? w.started_at) <= fetchStart)
      .map((w) => w.id);
    if (removed.length) await deleteWorkoutsLocal(removed);
    // Exercises and sets removed on another device, in the workouts the server sent.
    const pulledIds = ws.map((w) => w.id).filter((id) => !keep.has(id));
    const localWes = (await db.workout_exercises.where("workout_id").anyOf(pulledIds).primaryKeys()) as string[];
    const localSets = (await db.sets.where("workout_exercise_id").anyOf(localWes).primaryKeys()) as string[];
    const remoteWes = new Set(wes.map((we) => we.id));
    const remoteSets = new Set(ss.map((s) => s.id));
    await db.workout_exercises.bulkDelete(localWes.filter((id) => !remoteWes.has(id)));
    await db.sets.bulkDelete(localSets.filter((id) => !remoteSets.has(id)));
    await db.workouts.bulkPut(ws);
    await db.workout_exercises.bulkPut(wes);
    await db.sets.bulkPut(ss);
    return true;
  });
  if (applied === "again") return pull(days);
  if (!applied) return;
  await db.meta.put({ key: "lastPull", value: now() });
  // This device is now up to date with the server: work that must not run on a stale copy may start.
  if ((await pullTables()) && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(PULLED_EVENT));
  }
  // Last, and never the reason a pull fails: the first download of a long food log can be slow.
  await pullFood().catch((e: unknown) => console.warn("food pull failed, will retry", e instanceof Error ? e.message : ""));
}

/** Fired on window after pull() has applied the server's rows (lib/catchUpWeek.ts tidies then). */
export const PULLED_EVENT = "lift:pulled";

type Client = ReturnType<typeof supabaseBrowser>;

async function selectAll(supabase: Client, table: string, columns: string, filter?: (q: ReturnType<ReturnType<Client["from"]>["select"]>) => unknown) {
  const base = supabase.from(table).select(columns);
  const q = (filter ? filter(base) : base) as PromiseLike<{ data: unknown; error: unknown }>;
  const { data, error } = await q;
  return !error && Array.isArray(data) ? (data as Record<string, unknown>[]) : null;
}

const PLANNED_COLUMNS = "id, date, routine_id, status, workout_id, skip_reason, skip_note, moved_to, moved_from, was_marked, created_at";

/** Planned days with their own reminder time; a server without that column (migration 0005 not applied) still returns the rest. */
async function pullPlannedDays(supabase: Client) {
  return (await selectAll(supabase, "planned_days", `${PLANNED_COLUMNS}, reminder_time`)) ?? (await selectAll(supabase, "planned_days", PLANNED_COLUMNS));
}

const CUSTOM_COLUMNS = "id, name, muscle_groups, secondary_groups, equipment, category, mechanic, force, level, instructions, image_urls, tiktok_url, video_url";

/**
 * The user's own exercises with deleted_at; a server without that column
 * (migration 0010 not applied) still returns the rest. Only a missing column
 * falls back: after any other error a deleted exercise must not come back.
 */
async function pullCustomExercises(supabase: Client, uid: string) {
  const get = (columns: string) => supabase.from("exercises").select(columns).eq("owner_id", uid);
  let { data, error } = await get(`${CUSTOM_COLUMNS}, deleted_at`);
  if (isMissingDeletedAt(error)) ({ data, error } = await get(CUSTOM_COLUMNS));
  return !error && Array.isArray(data) ? (data as unknown as Record<string, unknown>[]) : null;
}

const clean = <T>(rows: Record<string, unknown>[] | null, map: (r: Record<string, unknown>) => T | null): T[] | null =>
  rows ? rows.map(map).filter((x): x is T => x !== null) : null;

/** Ids per `.in()` request when fetching pictures: keeps the URL short and each response small. */
export const MEDIA_BATCH = 50;

/**
 * Exercise pictures, downloading the photos and covers only for rows that are
 * missing here or changed later on the server than here (by each row's own
 * change time, never "newer than the newest local row": device clocks differ).
 * Null when a request fails.
 */
async function pullMedia(supabase: Client) {
  const heads = clean(await selectAll(supabase, MEDIA, "exercise_id, updated_at"), mediaFromRemote);
  if (!heads) return null;
  const local = await db.exercise_media.bulkGet(heads.map((r) => r.exercise_id));
  const ids = heads.filter((r, i) => !local[i] || !isNewerRename(local[i]!, r)).map((r) => r.exercise_id);
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += MEDIA_BATCH) {
    const batch = ids.slice(i, i + MEDIA_BATCH);
    const got = await selectAll(supabase, MEDIA, "exercise_id, photo, thumbnail_url, video_url, updated_at", (q) => q.in("exercise_id", batch));
    if (!got) return null;
    rows.push(...got);
  }
  return rows;
}

/**
 * Sync across devices for the rest of the local store: the user's planned days,
 * routines (+ their exercises), measurements, custom exercises, exercise renames,
 * exercise pictures, Catch up weeks and next workout targets.
 *
 * Upsert only: rows on the server are written locally, local rows are never
 * deleted here (a delete made on another device does not remove a row on this
 * one; last write wins, no tombstones), except custom exercises the server
 * marks deleted (deleted_at, migration 0010). Runs only with an empty outbox (queued
 * renames and pictures aside), so it never overwrites unsent edits. Renames and
 * pictures are merged row by row instead: the later change wins, a reset or
 * removal included (Catch up weeks and next targets too). A table that fails to
 * load is skipped, the others still apply (so are the renames, pictures, Catch up
 * and next target tables on a server without migration 0006, 0007, 0009 or
 * 0012). True when the rows were applied
 * and planned_days, routines and routine_exercises all loaded.
 */
export async function pullTables(): Promise<boolean> {
  if (!supabaseConfigured || !navigator.onLine) return false;
  if ((await unsentForPull()) > 0) return false;
  const supabase = supabaseBrowser();
  const { data: auth } = await supabase.auth.getSession();
  const uid = auth.session?.user.id;
  if (!uid || !(await claimOwner(uid))) return false;

  const [planned, routines, routineExercises, measurements, custom, renames, media, weeks, targets] = await Promise.all([
    pullPlannedDays(supabase),
    selectAll(supabase, "routines", "id, name, day_label, source, kind, source_url, platform, thumbnail_url, creator, notes, created_at, split_day_id"),
    selectAll(supabase, "routine_exercises", "id, routine_id, exercise_id, position, target_sets, target_reps"),
    selectAll(supabase, "measurements", "id, type, value, date"),
    pullCustomExercises(supabase, uid),
    selectAll(supabase, RENAMES, "exercise_id, name, updated_at"),
    pullMedia(supabase),
    selectAll(supabase, CATCH_UP, "week, data, updated_at"),
    selectAll(supabase, NEXT_TARGETS, "exercise_id, target, updated_at"),
  ]);

  const days = clean(planned, plannedDayFromRemote);
  const rs = clean(routines, routineFromRemote);
  const res = clean(routineExercises, routineExerciseFromRemote);
  const ms = clean(measurements, measurementFromRemote);
  const cs = clean(custom, customExerciseFromRemote);
  const csGone = custom ? deletedCustomExerciseIds(custom) : [];
  const rn = clean(renames, renameFromRemote);
  const md = clean(media, mediaFromRemote);
  const cw = clean(weeks, catchUpWeekFromRemote);
  const nt = clean(targets, nextTargetFromRemote);

  const queuedLoserDeletes = await db.transaction("rw", [db.planned_days, db.routines, db.routine_exercises, db.measurements, db.custom_exercises, db.exercise_renames, db.exercise_media, db.catch_up_weeks, db.next_targets, db.outbox, db.meta], async () => {
    // Re-check inside the transaction: a write may have been queued meanwhile.
    // Local writes and their queue entries commit together (writeAndQueue), so
    // an empty outbox here means no local edit is newer than the server.
    if ((await unsentForPull()) > 0) return null;
    // Another account took the device over while the requests were in flight.
    if ((await db.meta.get(OWNER_KEY))?.value !== uid) return null;
    let queued = false;
    if (days) {
      const { keep: unique, losers, relinked } = splitPlannedDays(days);
      // Two devices marked the same date: delete the losing rows on the server
      // too. A winner that took over a loser's workout link is uploaded again.
      if (losers.length) {
        await db.outbox.bulkAdd([
          ...relinked.map((r) => ({ table: "planned_days" as const, op: "upsert" as const, row: { ...r } as Record<string, unknown>, created_at: now() })),
          ...losers.map((l) => ({ table: "planned_days" as const, op: "delete" as const, row: { id: l.id }, created_at: now() })),
        ]);
        queued = true;
      }
      // planned_days has a unique local `date`. Clear every local row that sits on
      // an incoming date or has an incoming id first, then write: rows that swap
      // dates between devices (A 27th->28th, B 28th->27th) can never collide.
      const clash = await db.planned_days.where("date").anyOf(unique.map((d) => d.date)).primaryKeys();
      await db.planned_days.bulkDelete([...new Set([...(clash as string[]), ...unique.map((d) => d.id)])]);
      await db.planned_days.bulkPut(unique);
    }
    if (rs) await db.routines.bulkPut(rs);
    if (res) await db.routine_exercises.bulkPut(res);
    if (ms) {
      // One entry per type per day locally: the server row replaces a local one with another id.
      for (const m of ms) {
        const same = await db.measurements.where("[type+date]").equals([m.type, m.date]).toArray();
        await db.measurements.bulkDelete(same.filter((x) => x.id !== m.id).map((x) => x.id));
      }
      await db.measurements.bulkPut(ms);
    }
    if (cs) await db.custom_exercises.bulkPut(cs);
    // Deleted on some device (deleted_at): the server keeps the row for finished workouts, this device drops it.
    if (csGone.length) await db.custom_exercises.bulkDelete(csGone);
    if (rn?.length) {
      // Row by row, the later change wins: a rename or reset queued here and not
      // yet sent stays when it is newer (the server will keep it too).
      const local = await db.exercise_renames.bulkGet(rn.map((r) => r.exercise_id));
      await db.exercise_renames.bulkPut(rn.filter((r, i) => isNewerRename(r, local[i])));
    }
    if (md?.length) {
      // Pictures merge the same way as renames (isNewerRename compares change times only),
      // against the local rows as they are now: an edit made during the download still wins.
      const local = await db.exercise_media.bulkGet(md.map((r) => r.exercise_id));
      await db.exercise_media.bulkPut(md.filter((r, i) => isNewerRename(r, local[i])));
    }
    if (cw?.length) {
      // Catch up weeks merge the same way: the later change wins, a queued newer one here stays.
      const local = await db.catch_up_weeks.bulkGet(cw.map((r) => r.week));
      await db.catch_up_weeks.bulkPut(cw.filter((r, i) => isNewerRename(r, local[i])));
    }
    if (nt?.length) {
      // Next targets too: a clear made on another device (no target) replaces an older target here.
      const local = await db.next_targets.bulkGet(nt.map((r) => r.exercise_id));
      await db.next_targets.bulkPut(nt.filter((r, i) => isNewerRename(r, local[i])));
    }
    return queued;
  });
  if (queuedLoserDeletes === null) return false;
  if (queuedLoserDeletes) void flush();
  // Up to date only when the days and the routines they name all loaded.
  return !!(days && rs && res);
}

/** meta key: set once the server has said what food settings the account has, none included (pullFood). */
export const FOOD_SETTINGS_LOADED_KEY = "food:settings_loaded";
/** Rows per request when listing the food log: well under the 1000 rows a Supabase request returns at most. */
export const FOOD_PAGE = 500;
/** Ids per `.in()` request when downloading meals and foods. */
export const FOOD_BATCH = 100;

/**
 * The meals or foods that are missing here or changed later on the server than
 * here. A food log grows by thousands of rows a year, so it is listed page by
 * page and only the rows that differ are downloaded. After a failed request it
 * returns what it has: rows merge one by one, so the next pull gets the rest. A
 * server without meals.ai_guess (migration 0015 not applied) still returns the
 * rest of each meal; only that missing column falls back.
 */
async function pullChanged(supabase: Client, table: "meals" | "foods", columns: string) {
  const ids: string[] = [];
  for (let last = ""; ; ) {
    const page = await selectAll(supabase, table, "id, updated_at", (q) => (last ? q.gt("id", last) : q).order("id").limit(FOOD_PAGE));
    if (!page) break;
    const heads = page as { id: string; updated_at: string }[];
    const local = await db.table<{ updated_at: string }, string>(table).bulkGet(heads.map((r) => r.id));
    ids.push(...heads.filter((r, i) => !local[i] || !isNewerRename(local[i], r)).map((r) => r.id));
    if (heads.length < FOOD_PAGE) break;
    last = heads[heads.length - 1].id;
  }
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += FOOD_BATCH) {
    const batch = ids.slice(i, i + FOOD_BATCH);
    const get = (c: string) => supabase.from(table).select(c).in("id", batch);
    let { data, error } = await get(columns);
    if (isMissingAiGuess(error)) ({ data, error } = await get(columns.replace(", ai_guess", "")));
    if (error || !Array.isArray(data)) break;
    rows.push(...(data as unknown as Record<string, unknown>[]));
  }
  return rows;
}

/**
 * Pull the food log (meals, the user's own foods, food settings). Merged row by
 * row like renames: the later change wins, deletes included, so it needs no empty
 * outbox. A table that fails to load, or a server without migration 0013, changes nothing.
 * The settings come first, on their own, and mark that this device now knows what the
 * account has (foodSettingsLoaded in lib/food/log.ts), none included.
 */
export async function pullFood(): Promise<void> {
  if (!supabaseConfigured || !navigator.onLine) return;
  const supabase = supabaseBrowser();
  const { data: auth } = await supabase.auth.getSession();
  const uid = auth.session?.user.id;
  if (!uid || !(await claimOwner(uid))) return;

  const settingsRows = await selectAll(supabase, "food_settings", "activity, kcal_goal, protein_goal, tracked, supplements, supplement_log, diet, never_suggest, updated_at");
  const settings = clean(settingsRows, foodSettingsFromRemote)?.[0];
  // A row this version cannot read is not "none": the settings then stay unloaded.
  if (settings || settingsRows?.length === 0) {
    await db.transaction("rw", [db.food_settings, db.meta], async () => {
      if ((await db.meta.get(OWNER_KEY))?.value !== uid) return;
      if (settings && isNewerRename(settings, await db.food_settings.get(FOOD_SETTINGS_ID))) await db.food_settings.put(settings);
      await db.meta.put({ key: FOOD_SETTINGS_LOADED_KEY, value: true });
    });
  }

  const [mealRows, foodRows] = await Promise.all([
    pullChanged(supabase, "meals", "id, date, eaten_at, name, serves, source, photo_path, ingredients, ai_guess, updated_at, deleted_at"),
    pullChanged(supabase, "foods", "id, kind, name, serves, ingredients, per100, units, updated_at, deleted_at"),
  ]);
  const meals = clean(mealRows, mealFromRemote) ?? [];
  const foods = clean(foodRows, userFoodFromRemote) ?? [];

  await db.transaction("rw", [db.meals, db.foods, db.meta], async () => {
    // Another account took the device over while the requests were in flight.
    if ((await db.meta.get(OWNER_KEY))?.value !== uid) return;
    // Compared with the local rows as they are now: an edit made during the download still wins.
    const localMeals = await db.meals.bulkGet(meals.map((r) => r.id));
    // A guess the server does not have (yet) stays here.
    const kept = meals.map((r, i) => (r.ai_guess || !localMeals[i]?.ai_guess ? r : { ...r, ai_guess: localMeals[i].ai_guess }));
    await db.meals.bulkPut(kept.filter((r, i) => isNewerRename(r, localMeals[i])));
    const localFoods = await db.foods.bulkGet(foods.map((r) => r.id));
    await db.foods.bulkPut(foods.filter((r, i) => isNewerRename(r, localFoods[i])));
  });
}

async function deleteWorkoutsLocal(ids: string[]) {
  const wes = await db.workout_exercises.where("workout_id").anyOf(ids).toArray();
  await db.sets.where("workout_exercise_id").anyOf(wes.map((w) => w.id)).delete();
  await db.workout_exercises.bulkDelete(wes.map((w) => w.id));
  await db.workouts.bulkDelete(ids);
}

/** Delete a workout locally and remotely (cascade on the server). */
export async function deleteWorkout(id: string) {
  // Local child ids, read first, so dead letters of exercises and sets that
  // synced fine (or of their records) are dropped with the workout.
  const knownWes = (await db.workout_exercises.where("workout_id").equals(id).toArray()).map((w) => w.id);
  const knownSets = (await db.sets.where("workout_exercise_id").anyOf(knownWes).primaryKeys()) as string[];
  // Local delete, outbox purge, the queued delete and the dead-letter drop commit together.
  await db.transaction("rw", [db.workouts, db.workout_exercises, db.sets, db.outbox, db.meta], async () => {
    await deleteWorkoutsLocal([id]);
    // Drop any queued uploads for it, then queue the delete.
    const wes = new Set<string>();
    for (const item of await db.outbox.toArray()) {
      if (item.table === "workout_exercises" && item.row.workout_id === id) wes.add(item.row.id as string);
    }
    await db.outbox
      .filter(
        (i) =>
          (i.table === "workouts" && i.row.id === id) ||
          (i.table === "workout_exercises" && i.row.workout_id === id) ||
          (i.table === "sets" && wes.has(i.row.workout_exercise_id as string)),
      )
      .delete();
    await enqueue([{ table: "workouts" as SyncTable, op: "delete", row: { id } }]);
    await dropDeadLettersFor([{ table: "workouts", op: "delete", row: { id } }], { workoutExerciseIds: knownWes, setIds: knownSets });
  });
}

/** Start background syncing: on load, when connectivity returns, and periodically. */
export function startSync() {
  // Once per app start: give rejected items another chance (e.g. after 0002 was applied).
  void retryDeadLetters()
    .catch(() => 0)
    .then(() => pull())
    .catch(() => {});
  const online = () => void flush().then(() => pull()).catch(() => {});
  window.addEventListener("online", online);
  const t = setInterval(() => void flush(), 30_000);
  return () => {
    clearInterval(t);
    window.removeEventListener("online", online);
  };
}
