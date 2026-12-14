"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { db, type ExerciseMediaRow } from "./offline/db";
import { cleanMediaPhoto, cleanMediaThumbnail, cleanMediaVideo, MAX_MEDIA_IMAGE } from "./offline/remote";
import { writeAndQueue } from "./offline/sync";
import { nextRenameTime } from "./renames";

/** The user's picture and video link row for an exercise (undefined while loading or when there is none). */
export const useExerciseMedia = (id: string) => useLiveQuery(() => db.exercise_media.get(id), [id]);

/**
 * Write the row and queue it for sync in one transaction. All fields null is a
 * removal, kept as a row so it reaches the other devices too. Unsafe values
 * are stored as null.
 */
async function writeMedia(id: string, fields: Omit<ExerciseMediaRow, "exercise_id" | "updated_at">) {
  await writeAndQueue([db.exercise_media], async () => {
    const row: ExerciseMediaRow = {
      exercise_id: id,
      photo: cleanMediaPhoto(fields.photo),
      thumbnail_url: cleanMediaThumbnail(fields.thumbnail_url),
      video_url: cleanMediaVideo(fields.video_url),
      updated_at: nextRenameTime((await db.exercise_media.get(id))?.updated_at),
    };
    await db.exercise_media.put(row);
    return [{ table: "exercise_media", op: "upsert", row: { ...row } }];
  });
}

/**
 * Save the user's photo (a small data URL, see shrinkPhoto) and video link for
 * any exercise. Without a photo, the link's cover is fetched with
 * `fetchThumbnail` (offline or Instagram: none) and kept while the link stays
 * the same; with a photo it is not needed, as the photo always wins. Throws,
 * writing nothing, when a photo or link is given but is not safe to store
 * (check links with cleanMediaVideo first), so a bad input never saves as a removal.
 */
export async function saveExerciseMedia(
  id: string,
  draft: { photo: string | null; video_url: string | null },
  fetchThumbnail: (url: string) => Promise<string | null>,
): Promise<void> {
  const photo = cleanMediaPhoto(draft.photo);
  const video_url = cleanMediaVideo(draft.video_url);
  if ((draft.photo && !photo) || (draft.video_url?.trim() && !video_url)) throw new Error("The photo or link cannot be saved");
  const current = await db.exercise_media.get(id);
  let thumbnail_url: string | null = null;
  if (video_url && current?.video_url === video_url && current.thumbnail_url) thumbnail_url = current.thumbnail_url;
  // Fetched before the write: no network call inside a transaction.
  else if (video_url && !photo) thumbnail_url = await fetchThumbnail(video_url).catch(() => null);
  await writeMedia(id, { photo, thumbnail_url, video_url });
}

/** Remove the user's picture and link: the exercise shows its original pictures again. */
export async function removeExerciseMedia(id: string): Promise<void> {
  await writeMedia(id, { photo: null, thumbnail_url: null, video_url: null });
}

/** Longest side and JPEG quality tried in turn until the photo fits MAX_MEDIA_IMAGE. */
export const PHOTO_STEPS: readonly (readonly [number, number])[] = [
  [1024, 0.8],
  [800, 0.75],
  [640, 0.7],
  [480, 0.65],
  [320, 0.6],
];

/** Width and height scaled so the longest side is at most `maxSide` (never enlarged, at least 1px). */
export function scaledSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The first encoding (PHOTO_STEPS order) that is a valid image data URL within
 * `max` characters. Throws when even the smallest is too big.
 */
export async function fitPhoto(encode: (maxSide: number, quality: number) => Promise<string>, max = MAX_MEDIA_IMAGE): Promise<string> {
  for (const [side, quality] of PHOTO_STEPS) {
    const url = await encode(side, quality);
    if (url.length <= max && cleanMediaPhoto(url)) return url;
  }
  throw new Error("The photo is too big");
}

/** Shrinks a chosen photo on the device to a small JPEG data URL (within the covers' cap). */
export async function shrinkPhoto(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file);
  try {
    return await fitPhoto(async (side, quality) => {
      const { width, height } = scaledSize(bmp.width, bmp.height, side);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")!.drawImage(bmp, 0, 0, width, height);
      return canvas.toDataURL("image/jpeg", quality);
    });
  } finally {
    bmp.close();
  }
}
