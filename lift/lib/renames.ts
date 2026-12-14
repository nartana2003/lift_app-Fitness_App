"use client";

import { db, type ExerciseRenameRow } from "./offline/db";
import { writeAndQueue } from "./offline/sync";

/**
 * The change time for a new rename: now, but always after the row it replaces,
 * so a change made here wins over what this device last saw even when the
 * clock went back or another device's clock runs ahead.
 */
export function nextRenameTime(previous: string | undefined, now: Date = new Date()): string {
  const prev = previous ? Date.parse(previous) : NaN;
  return new Date(Number.isNaN(prev) ? now.getTime() : Math.max(now.getTime(), prev + 1)).toISOString();
}

/**
 * Give any exercise (catalogue or custom) your own name. Pass null/"" to go back
 * to the original. Saved here and queued for sync in one transaction; a reset
 * is kept as a row with no name so it reaches the other devices too.
 */
export async function renameExercise(id: string, name: string | null) {
  const clean = name?.trim() || null;
  await writeAndQueue([db.exercise_renames], async () => {
    const row: ExerciseRenameRow = { exercise_id: id, name: clean, updated_at: nextRenameTime((await db.exercise_renames.get(id))?.updated_at) };
    await db.exercise_renames.put(row);
    return [{ table: "exercise_renames", op: "upsert", row: { ...row } }];
  });
}
