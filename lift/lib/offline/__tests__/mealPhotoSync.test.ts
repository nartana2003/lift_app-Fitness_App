import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Meal photos: stored with the meal, uploaded, fetched on another device, deleted with
// the meal, and kept on the device while migration 0014 is not applied. In-memory fake
// storage only (the real bucket rules are in tests/integration/mealPhotos.itest.ts).
const UID = "11111111-1111-4111-8111-111111111111";
const cloud = vi.hoisted(() => ({
  uid: "11111111-1111-4111-8111-111111111111",
  objects: new Map<string, Blob>(),
  uploads: 0,
  error: null as { message: string } | null,
  onUpload: undefined as undefined | (() => Promise<unknown>),
  onDownload: undefined as undefined | (() => Promise<unknown>),
  /** Meals that are not deleted on the server. */
  live: new Set<string>(),
  mealsError: null as { message: string } | null,
}));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: cloud.uid } } } }) },
    from: () => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          is: async () => (cloud.mealsError ? { data: null, error: cloud.mealsError } : { data: cloud.live.has(id) ? [{ id }] : [], error: null }),
        }),
      }),
    }),
    storage: {
      from: () => ({
        upload: async (path: string, blob: Blob) => {
          cloud.uploads++;
          await cloud.onUpload?.();
          if (cloud.error) return { error: cloud.error };
          cloud.objects.set(path, blob);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          if (cloud.error) return { error: cloud.error };
          paths.forEach((p) => cloud.objects.delete(p));
          return { error: null };
        },
        download: async (path: string) => {
          await cloud.onDownload?.();
          const data = cloud.objects.get(path);
          return data ? { data, error: null } : { data: null, error: { message: "missing" } };
        },
      }),
    },
  }),
}));
// The outbox stays queued: uploading meals is covered by foodSync.test.ts.
const net = { onLine: true };
vi.stubGlobal("navigator", net);
vi.mock("../sync", async (original) => {
  const real = await original<typeof import("../sync")>();
  return {
    ...real,
    writeAndQueue: async (tables: never[], write: () => Promise<object[]>) => {
      await db.transaction("rw", [...tables, db.outbox], async () => {
        await db.outbox.bulkAdd((await write()) as never[]);
      });
    },
  };
});

const { db } = await import("../db");
const { claimOwner } = await import("../owner");
const { deleteMeal, saveMeal } = await import("@/lib/food/log");
const { fetchMealPhoto, syncMealPhotos } = await import("../mealPhotoSync");

const blob = () => new Blob(["photo"], { type: "image/jpeg" });
const NOON = new Date("2026-12-24T02:00:00.000Z");
const meal = { date: "2026-12-24", eaten_at: NOON.toISOString(), name: "Lunch", serves: 1, source: "photo" as const, ingredients: [] };
const save = (photo?: Blob) => saveMeal(meal, NOON, photo);
/** The outbox reaches the server. */
const sentAll = () => db.outbox.clear();
const deletes = async () => (await db.meta.get("meal_photos:deleted"))?.value ?? [];

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  cloud.objects.clear();
  Object.assign(cloud, { uid: UID, uploads: 0, error: null, onUpload: undefined, onDownload: undefined, mealsError: null });
  cloud.live.clear();
  net.onLine = true;
});
afterAll(() => vi.unstubAllGlobals());

describe("upload", () => {
  it("uploads once to the account's own folder, then gives the meal its path and queues it", async () => {
    const { id } = await save(blob());
    await save();
    expect((await db.meals.get(id))?.photo_path).toBeNull();
    await syncMealPhotos();
    await syncMealPhotos();
    expect([...cloud.objects.keys()]).toEqual([`${UID}/${id}.jpg`]);
    expect(cloud.uploads).toBe(1);
    const row = await db.meals.get(id);
    // Only just newer, so an edit made on another device since still wins.
    expect(row).toMatchObject({ photo_path: `${UID}/${id}.jpg`, updated_at: "2026-12-24T02:00:00.001Z" });
    expect((await db.outbox.toArray()).at(-1)?.row).toEqual(row);
  });

  it("does nothing offline, and tries again after a failure without touching the meal", async () => {
    const { id } = await save(blob());
    net.onLine = false;
    await syncMealPhotos();
    expect(cloud.uploads).toBe(0);
    net.onLine = true;
    cloud.error = { message: "network" };
    await syncMealPhotos();
    expect((await db.meals.get(id))?.photo_path).toBeNull();
    expect(await db.meal_photos.count()).toBe(1);
    cloud.error = null;
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(1);
  });

  it("stops at the first photo while the bucket does not exist (0014 not applied), keeping them all", async () => {
    await save(blob());
    await save(blob());
    cloud.error = { message: "Bucket not found" };
    await syncMealPhotos();
    expect(cloud.uploads).toBe(1);
    expect(await db.meal_photos.count()).toBe(2);
    expect(await db.meals.count()).toBe(2);
  });

  it("uploads again when an edit from another device dropped the path", async () => {
    const { id } = await save(blob());
    await syncMealPhotos();
    await db.meals.update(id, { photo_path: null });
    await syncMealPhotos();
    expect((await db.meals.get(id))?.photo_path).toBe(`${UID}/${id}.jpg`);
  });
});

it("a photo saved during a run is sent by that run", async () => {
  await save(blob());
  cloud.onUpload = async () => {
    cloud.onUpload = undefined;
    await save(blob());
    void syncMealPhotos();
  };
  await syncMealPhotos();
  expect(cloud.objects.size).toBe(2);
});

describe("delete", () => {
  it("removes the photo here at once and on the server on the next run", async () => {
    const { id } = await save(blob());
    await syncMealPhotos();
    await deleteMeal(id);
    expect(await db.meal_photos.count()).toBe(0);
    expect(await deletes()).toEqual([id]);
    // Not before the delete itself has reached the server.
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(1);
    await sentAll();
    cloud.error = { message: "network" };
    await syncMealPhotos();
    expect(await deletes()).toEqual([id]);
    cloud.error = null;
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(0);
    expect(await deletes()).toEqual([]);
  });

  it("a delete that loses to a newer edit leaves the photo on the server", async () => {
    const { id } = await save(blob());
    await syncMealPhotos();
    await deleteMeal(id);
    await sentAll();
    cloud.live.add(id);
    cloud.mealsError = { message: "network" };
    await syncMealPhotos();
    expect(await deletes()).toEqual([id]);
    cloud.mealsError = null;
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(1);
    expect(await deletes()).toEqual([]);
  });

  it("waits while the delete was refused by the server", async () => {
    const { id } = await save(blob());
    await syncMealPhotos();
    await deleteMeal(id);
    const [last] = (await db.outbox.toArray()).slice(-1);
    await sentAll();
    await db.meta.put({ key: "outbox:dead", value: [{ ...last, code: "23514", message: "check", at: "t", tries: 1 }] });
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(1);
    expect(await deletes()).toEqual([id]);
  });

  it("a meal without a photo leaves nothing to remove", async () => {
    await deleteMeal((await save()).id);
    expect(await deletes()).toEqual([]);
  });

  it("a meal deleted on another device loses its photo here too", async () => {
    const { id } = await save(blob());
    await db.meals.update(id, { deleted_at: NOON.toISOString() });
    await syncMealPhotos();
    expect(await db.meal_photos.count()).toBe(0);
    expect(cloud.uploads).toBe(0);
  });

  it("a meal deleted while its photo uploads does not leave a copy behind", async () => {
    const { id } = await save(blob());
    cloud.onUpload = () => deleteMeal(id);
    await syncMealPhotos();
    expect((await db.meals.get(id))?.photo_path).toBeNull();
    expect(cloud.objects.size).toBe(1);
    expect(await deletes()).toEqual([id]);
    await sentAll();
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(0);
    expect(await db.meal_photos.count()).toBe(0);
  });

  it("keeps the photo of a meal that is back", async () => {
    const { id } = await save(blob());
    await db.meta.put({ key: "meal_photos:deleted", value: [id] });
    await syncMealPhotos();
    expect(cloud.objects.size).toBe(1);
    expect(await deletes()).toEqual([]);
  });
});

describe("fetchMealPhoto", () => {
  const remote = async (path = (id: string) => `${UID}/${id}.jpg`) => {
    const { id } = await save();
    await db.meals.update(id, { photo_path: path(id) });
    cloud.objects.set(path(id), blob());
    return id;
  };

  it("brings a photo from the server and keeps it", async () => {
    const id = await remote();
    await fetchMealPhoto(id);
    expect(await db.meal_photos.get(id)).toBeDefined();
  });

  it("keeps nothing when the meal is deleted, or another account takes over, while it downloads", async () => {
    const id = await remote();
    cloud.onDownload = () => deleteMeal(id);
    await fetchMealPhoto(id);
    const other = await remote();
    cloud.onDownload = () => db.meta.put({ key: "sync:owner", value: "other" });
    await fetchMealPhoto(other);
    expect(await db.meal_photos.count()).toBe(0);
  });

  it("does nothing offline, for a meal with no photo, or for another account's path", async () => {
    await fetchMealPhoto((await save()).id);
    await fetchMealPhoto(await remote((id) => `someone/${id}.jpg`));
    const id = await remote();
    net.onLine = false;
    await fetchMealPhoto(id);
    expect(await db.meal_photos.count()).toBe(0);
  });
});

describe("another account on this device", () => {
  it("is refused while a photo is not uploaded, then starts with none of them", async () => {
    await save(blob());
    await claimOwner(UID);
    await db.outbox.clear();
    expect(await claimOwner("other")).toBe(false);
    await syncMealPhotos();
    await db.outbox.clear();
    expect(await claimOwner("other")).toBe(true);
    expect(await db.meal_photos.count()).toBe(0);
  });
});
