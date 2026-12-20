"use client";

import { db, uuid, type CustomExerciseRow } from "./offline/db";
import { tiktokUrl, type Equipment, type MuscleGroup } from "./muscles";
import { enqueue } from "./offline/sync";

export const isCustomId = (id: string) => id.startsWith("custom-");

type CustomExerciseInput = {
  name: string;
  muscle_groups?: MuscleGroup[];
  secondary_groups?: MuscleGroup[];
  equipment?: Equipment;
  /** "cardio" logs time and distance like the catalogue's cardio (lib/cardio.ts). */
  category?: "strength" | "cardio";
  video_url?: string;
  /** The source video's thumbnail (https), shown as the exercise picture. */
  thumbnail_url?: string | null;
  instructions?: string[];
};

/** The row for `input`. Details the input leaves out come from `before` (an update), else the defaults. */
function customRow(id: string, input: CustomExerciseInput, before?: CustomExerciseRow): CustomExerciseRow {
  const name = input.name.trim();
  return {
    id,
    name,
    muscle_groups: input.muscle_groups ?? [],
    secondary_groups: input.secondary_groups ?? [],
    equipment: input.equipment ?? "Other",
    category: input.category ?? "strength",
    mechanic: before?.mechanic ?? null,
    force: before?.force ?? null,
    level: before?.level ?? "beginner",
    instructions: input.instructions ?? before?.instructions ?? [],
    // The link and its picture follow the input: no link given removes them.
    image_urls: input.thumbnail_url ? [input.thumbnail_url] : [],
    tiktok_url: tiktokUrl(name),
    video_url: input.video_url,
    custom: true,
  };
}

/** Write the row and queue it for sync (inside the caller's transaction). */
async function putCustom(row: CustomExerciseRow) {
  const remote: Record<string, unknown> = { ...row };
  delete remote.custom; // local-only marker
  await db.custom_exercises.put(row);
  await enqueue([{ table: "exercises", op: "upsert", row: remote }]);
}

export async function createCustomExercise(input: CustomExerciseInput): Promise<CustomExerciseRow> {
  const row = customRow(`custom-${uuid()}`, input);
  await db.transaction("rw", db.custom_exercises, db.outbox, () => putCustom(row));
  return row;
}

/**
 * Save new details over one of the user's own exercises (same id), e.g. when
 * the New exercise form retries. Null, writing and queueing nothing, when the
 * id is not a custom one or the exercise is gone (deleted here or on another device).
 */
export async function updateCustomExercise(id: string, input: CustomExerciseInput): Promise<CustomExerciseRow | null> {
  if (!isCustomId(id)) return null;
  return db.transaction("rw", db.custom_exercises, db.outbox, async () => {
    const before = await db.custom_exercises.get(id);
    if (!before) return null;
    const row = customRow(id, input, before);
    await putCustom(row);
    return row;
  });
}

/** Find an existing custom exercise by name (case-insensitive) or create it. */
export async function ensureCustomExercise(name: string, extra: Omit<CustomExerciseInput, "name"> = {}) {
  const existing = (await db.custom_exercises.toArray()).find((e) => e.name.toLowerCase() === name.trim().toLowerCase());
  return existing ?? createCustomExercise({ name, ...extra });
}

/**
 * Delete one of the user's own exercises and take it out of every routine and
 * the workout in progress, so nothing keeps pointing at the gone id. Finished
 * workouts keep their logged sets.
 */
export async function deleteCustomExercise(id: string) {
  if (!isCustomId(id)) return;
  await db.transaction("rw", db.custom_exercises, db.routine_exercises, db.active, db.outbox, async () => {
    const items: Parameters<typeof enqueue>[0] = [];

    const gone = await db.routine_exercises.filter((r) => r.exercise_id === id).toArray();
    for (const routineId of new Set(gone.map((r) => r.routine_id))) {
      const rows = (await db.routine_exercises.where("routine_id").equals(routineId).toArray()).sort((a, b) => a.position - b.position);
      const removed = rows.filter((r) => r.exercise_id === id);
      const left = rows.filter((r) => r.exercise_id !== id);
      const kept = left.map((r, position) => ({ ...r, position }));
      await db.routine_exercises.bulkDelete(removed.map((r) => r.id));
      await db.routine_exercises.bulkPut(kept);
      for (const r of removed) items.push({ table: "routine_exercises", op: "delete", row: { id: r.id } });
      // Only the rows that moved up are re-sent.
      kept.forEach((r, i) => {
        if (r.position !== left[i].position) items.push({ table: "routine_exercises", op: "upsert", row: r });
      });
    }

    const active = await db.active.get("active");
    if (active?.exercises.some((e) => e.exercise_id === id)) {
      await db.active.put({ ...active, exercises: active.exercises.filter((e) => e.exercise_id !== id) });
    }

    await db.custom_exercises.delete(id);
    // Last: routine_exercises.exercise_id references exercises(id) with no cascade, and the outbox sends in order.
    // flush sends it as a soft delete (deleted_at, migration 0010): finished workouts keep their sets, which
    // still reference the row, and every other device drops the exercise on its next pull.
    items.push({ table: "exercises", op: "delete", row: { id } });
    await enqueue(items);
  });
}
