"use client";

/**
 * Cloud backup of meal photos, on the model of photoSync.ts. A photo is stored in
 * Dexie (db.meal_photos, by the meal's id) with the meal, then uploaded to the
 * private `meal-photos` bucket at `<user id>/<meal id>.jpg`. The meal's photo_path is
 * set after the upload, so a meal without one still has its photo to send and the
 * meal itself never waits for the photo.
 *
 * Another device downloads a photo when the meal is opened (fetchMealPhoto), not all
 * of them at once. Until migration 0014 is applied the photos stay on the device.
 *
 * Every step fails soft: what did not work is tried again on the next run.
 */

import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";
import { after } from "../nextTarget";
import { db } from "./db";
import { claimOwner, getOwner, MEAL_PHOTOS_DELETED_KEY as DELETED_KEY } from "./owner";
import { MAX_PHOTO_BYTES } from "./photoSync";
import { isOwnPhotoPath, MEAL_PHOTO_BUCKET, photoPath } from "./remote";
import { deadLetters, writeAndQueue } from "./sync";

async function readDeleted(): Promise<string[]> {
  const v = (await db.meta.get(DELETED_KEY))?.value;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Drops a deleted meal's photo here and marks the server's copy for the next run to remove. */
export function queueMealPhotoDelete(id: string): Promise<void> {
  return db.transaction("rw", [db.meal_photos, db.meta], async () => {
    await db.meal_photos.delete(id);
    const deleted = await readDeleted();
    if (!deleted.includes(id)) await db.meta.put({ key: DELETED_KEY, value: [...deleted, id] });
  });
}

/** The signed-in account's id and the photo store, or null when this device cannot sync now. */
async function connect() {
  if (!supabaseConfigured || !navigator.onLine) return null;
  const supabase = supabaseBrowser();
  const { data } = await supabase.auth.getSession();
  const uid = data.session?.user.id;
  if (!uid || !(await claimOwner(uid))) return null;
  return { uid, supabase, bucket: supabase.storage.from(MEAL_PHOTO_BUCKET) };
}

let running: Promise<void> | null = null;
let again = false;

/** Removes the photos of deleted meals from the server and uploads new ones. Never rejects. */
export function syncMealPhotos(): Promise<void> {
  // What was saved or deleted during a run needs one more.
  if (running) again = true;
  running ??= (async () => {
    do {
      again = false;
      await run();
    } while (again);
  })()
    .catch(() => {})
    .finally(() => (running = null));
  return running;
}

/** True while a change to the meal is still on its way to the server, or was refused there. */
async function mealWaits(id: string): Promise<boolean> {
  return [...(await db.outbox.toArray()), ...(await deadLetters())].some((i) => i.table === "meals" && i.row.id === id);
}

async function run(): Promise<void> {
  const cloud = await connect();
  if (!cloud) return;
  const { uid, supabase, bucket } = cloud;
  const ids = (await db.meal_photos.toCollection().primaryKeys()) as string[];

  // Meals deleted on another device.
  for (const id of ids) if ((await db.meals.get(id))?.deleted_at) await queueMealPhotoDelete(id);

  for (const id of await readDeleted()) {
    const meal = await db.meals.get(id);
    // A meal that is back (from a backup) keeps its photo.
    if (!meal || meal.deleted_at) {
      if (await mealWaits(id)) continue;
      // A newer edit from another device wins over the delete: that meal keeps its photo.
      const { data: live, error: unknown } = await supabase.from("meals").select("id").eq("id", id).is("deleted_at", null);
      if (unknown || !Array.isArray(live)) continue;
      if (!live.length) {
        const { error } = await bucket.remove([photoPath(uid, id)]);
        if (error) continue;
      }
    }
    await db.transaction("rw", db.meta, async () => {
      await db.meta.put({ key: DELETED_KEY, value: (await readDeleted()).filter((x) => x !== id) });
    });
  }

  for (const id of ids) {
    const meal = await db.meals.get(id);
    if (!meal || meal.deleted_at || isOwnPhotoPath(uid, meal.photo_path)) continue;
    const blob = (await db.meal_photos.get(id))?.blob;
    if (!(blob instanceof Blob) || blob.size === 0 || blob.size > MAX_PHOTO_BYTES) continue;
    const path = photoPath(uid, id);
    const { error } = await bucket.upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
    // Migration 0014 is not applied: the other photos would fail the same way.
    if (error && /bucket not found/i.test(error.message)) return;
    if (error) continue;
    await writeAndQueue([db.meals, db.meal_photos, db.meta], async () => {
      const now = await db.meals.get(id);
      if (!now) return [];
      if (now.deleted_at) {
        // Deleted while uploading: the next run removes the copy.
        await queueMealPhotoDelete(id);
        return [];
      }
      // Only just newer than the meal as it is, so a real edit made on another device still wins.
      const row = { ...now, photo_path: path, updated_at: after(now.updated_at, new Date(now.updated_at)) };
      await db.meals.put(row);
      return [{ table: "meals", op: "upsert", row }];
    });
  }
}

/** Brings a meal's photo from the server to this device when it is not here. Never rejects. */
export async function fetchMealPhoto(id: string): Promise<void> {
  try {
    const path = (await db.meals.get(id))?.photo_path;
    if (!path || (await db.meal_photos.get(id))) return;
    const cloud = await connect();
    if (!cloud || !isOwnPhotoPath(cloud.uid, path)) return;
    const { data, error } = await cloud.bucket.download(path);
    if (error || !(data instanceof Blob) || data.size === 0 || data.size > MAX_PHOTO_BYTES) return;
    await db.transaction("rw", [db.meals, db.meal_photos, db.meta], async () => {
      // Deleted, or another account took the device over, while it was downloading.
      const meal = await db.meals.get(id);
      if (meal && !meal.deleted_at && (await getOwner()) === cloud.uid) await db.meal_photos.put({ id, blob: data });
    });
  } catch {
    // Shown without its photo; opening the meal again tries again.
  }
}
