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

export const createCustomExercise = (input: CustomExerciseInput) => saveCustomExercise(`custom-${uuid()}`, input);

/** Save new details over one of the user's own exercises (same id), e.g. when the New exercise form retries. */
export const updateCustomExercise = (id: string, input: CustomExerciseInput) => saveCustomExercise(id, input);

async function saveCustomExercise(id: string, input: CustomExerciseInput): Promise<CustomExerciseRow> {
  const name = input.name.trim();
  const row: CustomExerciseRow = {
    id,
    name,
    muscle_groups: input.muscle_groups ?? [],
    secondary_groups: input.secondary_groups ?? [],
    equipment: input.equipment ?? "Other",
    category: input.category ?? "strength",
    mechanic: null,
    force: null,
    level: "beginner",
    instructions: input.instructions ?? [],
    image_urls: input.thumbnail_url ? [input.thumbnail_url] : [],
    tiktok_url: tiktokUrl(name),
    video_url: input.video_url,
    custom: true,
  };
  const remote: Record<string, unknown> = { ...row };
  delete remote.custom; // local-only marker
  await db.transaction("rw", db.custom_exercises, db.outbox, async () => {
    await db.custom_exercises.put(row);
    await enqueue([{ table: "exercises", op: "upsert", row: remote }]);
  });
  return row;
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
