"use client";

// "Use" on a summary's Stalled lifts: the workout's suggestion for a lift, kept so the
// lift's next workout starts from it instead of last session. Kept in db.meta on this
// device, like the other plateau choices (plateau_fix_applied, plateau_dismissed).
// Logging a workout with the lift clears it; one logged on another device and pulled
// here makes it stale (see nextTargetFor).
import { db } from "./offline/db";
import type { Suggestion } from "./overload";

/** Meta key: { [exerciseId]: NextTarget }. */
export const NEXT_TARGETS_KEY = "next_targets";

/** A stored set count above this is not a real target. */
const MAX_SETS = 20;

/** The suggestion as it was shown, and when Use was tapped (ISO). */
export type NextTarget = Suggestion & { set_at: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, min: number) => typeof v === "number" && Number.isFinite(v) && v >= min;

/**
 * The lift's stored target, or null when there is none, it is malformed, or a session
 * of the lift started after it was set (`lastAt`: end of the lift's latest logged session, else its start).
 */
export function nextTargetFor(map: unknown, exerciseId: string, lastAt: string | undefined): NextTarget | null {
  if (!isObj(map) || !Object.hasOwn(map, exerciseId)) return null;
  const t = map[exerciseId];
  if (!isObj(t) || !(Number.isInteger(t.sets) && (t.sets as number) >= 1 && (t.sets as number) <= MAX_SETS) || !num(t.reps, 1) || !num(t.weight, 0) || typeof t.reason !== "string" || typeof t.set_at !== "string") return null;
  if (lastAt && Date.parse(lastAt) > Date.parse(t.set_at)) return null;
  return t as NextTarget;
}

const readMap = async () => {
  const v = (await db.meta.get(NEXT_TARGETS_KEY))?.value;
  return isObj(v) ? (v as Record<string, NextTarget>) : {};
};

/** Keeps `s` as the start of the lift's next workout. */
export async function setNextTarget(exerciseId: string, s: Suggestion, now = new Date()): Promise<NextTarget> {
  return db.transaction("rw", db.meta, async () => {
    const map = await readMap();
    // Undo finds its target by this time, so a second Use never shares the first one's.
    const prev = Date.parse(map[exerciseId]?.set_at ?? "");
    const at = prev >= now.getTime() ? new Date(prev + 1) : now;
    const t: NextTarget = { ...s, set_at: at.toISOString() };
    await db.meta.put({ key: NEXT_TARGETS_KEY, value: { ...map, [exerciseId]: t } });
    return t;
  });
}

/**
 * Drops the targets of these lifts; with `setAt`, only a target set at that time (Undo
 * must not drop one set again since). Call inside a transaction that includes db.meta.
 */
export async function clearNextTargets(exerciseIds: string[], setAt?: string): Promise<void> {
  const map = await readMap();
  const gone = exerciseIds.filter((id) => Object.hasOwn(map, id) && (setAt === undefined || map[id]?.set_at === setAt));
  if (!gone.length) return;
  for (const id of gone) delete map[id];
  await db.meta.put({ key: NEXT_TARGETS_KEY, value: map });
}

/** Undo of Use: the lift starts from its history again. */
export async function undoNextTarget(exerciseId: string, setAt: string): Promise<void> {
  await db.transaction("rw", db.meta, () => clearNextTargets([exerciseId], setAt));
}
