"use client";

// "Use" on a summary's Stalled lifts: the workout's suggestion for a lift, kept so the
// lift's next workout starts from it instead of last session. One row per lift in the
// next_targets table, synced to the user's other devices (later change wins, sync.ts).
// Logging a workout with the lift clears it (the clear syncs too); one logged on
// another device and pulled here makes it stale (see nextTargetFor).
import { db, type NextTargetRow } from "./offline/db";
import { cleanNextTarget } from "./offline/remote";
import { writeAndQueue } from "./offline/sync";
import type { Suggestion } from "./overload";

/** The suggestion as it was shown, and when Use was tapped (ISO). */
export type NextTarget = Suggestion & { set_at: string };

/**
 * The lift's stored target, or null when there is none, it is malformed, or a session
 * of the lift started after it was set (`lastAt`: end of the lift's latest logged session, else its start).
 */
export function nextTargetFor(map: unknown, exerciseId: string, lastAt: string | undefined): NextTarget | null {
  if (typeof map !== "object" || map === null || Array.isArray(map) || !Object.hasOwn(map, exerciseId)) return null;
  const t = cleanNextTarget((map as Record<string, unknown>)[exerciseId]);
  if (!t) return null;
  if (lastAt && Date.parse(lastAt) > Date.parse(t.set_at)) return null;
  return t;
}

/** Every lift's stored target ({ [exerciseId]: target }), for nextTargetFor. Cleared ones are left out. */
export async function nextTargetMap(): Promise<Record<string, unknown>> {
  const rows = await db.next_targets.toArray();
  return Object.fromEntries(rows.filter((r) => r.target !== null).map((r) => [r.exercise_id, r.target]));
}

/** A change time after `prev`: Undo finds a target by its time, so two changes never share one. */
export const after = (prev: string | undefined, now: Date) => {
  const p = Date.parse(prev ?? "");
  return (p >= now.getTime() ? new Date(p + 1) : now).toISOString();
};

/** Keeps `s` as the start of the lift's next workout. Throws, storing nothing, when it is not a usable target: uploaded, it would count as a clear and wipe the good one on the other devices. */
export async function setNextTarget(exerciseId: string, s: Suggestion, now = new Date()): Promise<NextTarget> {
  let t!: NextTarget;
  await writeAndQueue([db.next_targets], async () => {
    const at = after((await db.next_targets.get(exerciseId))?.updated_at, now);
    const clean = cleanNextTarget({ ...s, set_at: at });
    if (!clean) throw new Error("Not a usable next target");
    t = clean;
    const row: NextTargetRow = { exercise_id: exerciseId, target: t, updated_at: at };
    await db.next_targets.put(row);
    return [{ table: "next_targets", op: "upsert", row }];
  });
  return t;
}

/**
 * Clears the targets of these lifts; with `setAt`, only a target set at that time (Undo
 * must not drop one set again since). The cleared row stays, with no target, so the
 * clear reaches the other devices. Inside a transaction it must include db.next_targets and db.outbox.
 */
export async function clearNextTargets(exerciseIds: string[], setAt?: string, now = new Date()): Promise<void> {
  await writeAndQueue([db.next_targets], async () => {
    const rows = await db.next_targets.bulkGet([...new Set(exerciseIds)]);
    const gone = rows.filter((r): r is NextTargetRow => !!r && r.target !== null && (setAt === undefined || r.target?.set_at === setAt));
    const cleared: NextTargetRow[] = gone.map((r) => ({ exercise_id: r.exercise_id, target: null, updated_at: after(r.updated_at, now) }));
    await db.next_targets.bulkPut(cleared);
    return cleared.map((row) => ({ table: "next_targets" as const, op: "upsert" as const, row }));
  });
}

/** Undo of Use: the lift starts from its history again. */
export async function undoNextTarget(exerciseId: string, setAt: string): Promise<void> {
  await clearNextTargets([exerciseId], setAt);
}
