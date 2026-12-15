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

export async function deleteCustomExercise(id: string) {
  await db.transaction("rw", db.custom_exercises, db.outbox, async () => {
    await db.custom_exercises.delete(id);
    await enqueue([{ table: "exercises", op: "delete", row: { id } }]);
  });
}
