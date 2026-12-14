import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// exercise_media (migration 0007): owner-only access, size caps, the later
// change wins in the database whatever order devices upload in, and the real
// sync code uploads, removes and pulls pictures and video links.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, flush, pendingCount, pullTables } = await import("@/lib/offline/sync");
const { removeExerciseMedia, saveExerciseMedia } = await import("@/lib/exerciseMedia");

let alice: TestUser;
let bob: TestUser;
const catalogueId = `it-${randomUUID()}`;
const customId = `custom-${randomUUID()}`;
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const TIKTOK = "https://www.tiktok.com/@coach/video/123";
const COVER = "https://p16.tiktokcdn.com/cover.jpg";

const media = (exercise_id: string, fields: Record<string, string | null>, updated_at: string) => ({
  exercise_id,
  photo: null,
  thumbnail_url: null,
  video_url: null,
  ...fields,
  updated_at,
});
/** Let the sync pass a write queued offline started finish first, or flush() returns that (offline) pass. */
async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
}
const stored = async (user: TestUser, exercise_id: string) =>
  (await admin.from("exercise_media").select("photo, thumbnail_url, video_url, updated_at").eq("user_id", user.id).eq("exercise_id", exercise_id)).data;

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  holder.client = alice.client;
});

beforeEach(async () => {
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterAll(async () => {
  await deleteUser(alice);
  await deleteUser(bob);
  vi.unstubAllGlobals();
});

describe("row-level security", () => {
  it("the owner can write and read pictures of catalogue and custom ids that are not in the exercises table", async () => {
    const { error } = await alice.client.from("exercise_media").upsert([
      { ...media(catalogueId, { photo: PHOTO }, "2026-12-01T10:00:00Z"), user_id: alice.id },
      { ...media(customId, { video_url: TIKTOK, thumbnail_url: COVER }, "2026-12-01T10:00:00Z"), user_id: alice.id },
    ]);
    expect(error).toBeNull();
    const { data } = await alice.client.from("exercise_media").select("exercise_id");
    expect(data?.map((r) => r.exercise_id).sort()).toEqual([catalogueId, customId].sort());
  });

  it("fills user_id from the session when it is left out", async () => {
    const id = `it-${randomUUID()}`;
    expect((await alice.client.from("exercise_media").insert(media(id, { photo: PHOTO }, "2026-12-01T10:00:00Z"))).error).toBeNull();
    expect((await admin.from("exercise_media").select("user_id").eq("exercise_id", id)).data).toEqual([{ user_id: alice.id }]);
  });

  it("another account cannot read, change or delete them", async () => {
    expect((await bob.client.from("exercise_media").select("exercise_id").eq("user_id", alice.id)).data).toEqual([]);
    await bob.client.from("exercise_media").update({ photo: null }).eq("user_id", alice.id);
    await bob.client.from("exercise_media").delete().eq("user_id", alice.id);
    expect((await stored(alice, catalogueId))?.[0].photo).toBe(PHOTO);
  });

  it("another account cannot write a row in the owner's name", async () => {
    const { error } = await bob.client.from("exercise_media").insert({ ...media(`it-${randomUUID()}`, { photo: PHOTO }, "2026-12-05T10:00:00Z"), user_id: alice.id });
    expect(error?.code).toBe("42501");
  });

  it("each account has its own row for the same exercise", async () => {
    expect((await bob.client.from("exercise_media").upsert({ ...media(catalogueId, { video_url: TIKTOK }, "2026-12-01T09:00:00Z"), user_id: bob.id })).error).toBeNull();
    expect((await stored(bob, catalogueId))?.[0]).toMatchObject({ photo: null, video_url: TIKTOK });
    expect((await stored(alice, catalogueId))?.[0]).toMatchObject({ photo: PHOTO, video_url: null });
  });

  it("a signed-out visitor sees none", async () => {
    const { data } = await anonClient().from("exercise_media").select("exercise_id");
    expect(data ?? []).toEqual([]);
  });
});

describe("the database keeps rows small and the later change", () => {
  it("rejects an oversized picture or link and an empty exercise id", async () => {
    const big = `data:image/jpeg;base64,${"A".repeat(300_001)}`;
    const ins = (row: Record<string, unknown>) => alice.client.from("exercise_media").insert({ ...row, user_id: alice.id });
    expect((await ins(media(`it-${randomUUID()}`, { photo: big }, "2026-12-01T10:00:00Z"))).error?.code).toBe("23514");
    expect((await ins(media(`it-${randomUUID()}`, { thumbnail_url: big }, "2026-12-01T10:00:00Z"))).error?.code).toBe("23514");
    expect((await ins(media(`it-${randomUUID()}`, { video_url: `https://x.test/${"a".repeat(2100)}` }, "2026-12-01T10:00:00Z"))).error?.code).toBe("23514");
    expect((await ins(media("", { photo: PHOTO }, "2026-12-01T10:00:00Z"))).error?.code).toBe("23514");
  });

  it("an older or same-time upsert arriving last is ignored; a newer one applies", async () => {
    const id = `it-${randomUUID()}`;
    const up = (fields: Record<string, string | null>, at: string) => alice.client.from("exercise_media").upsert({ ...media(id, fields, at), user_id: alice.id });
    expect((await up({ photo: PHOTO }, "2026-12-02T10:00:00Z")).error).toBeNull();
    expect((await up({ video_url: TIKTOK }, "2026-12-01T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0]).toMatchObject({ photo: PHOTO, video_url: null });
    expect((await up({}, "2026-12-03T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].photo).toBeNull();
    expect((await up({ photo: PHOTO }, "2026-12-03T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].photo).toBeNull();
  });

  it("the API roles can reach the table (grants in 0007)", async () => {
    expect((await alice.client.from("exercise_media").select("exercise_id").limit(1)).error).toBeNull();
    expect((await admin.from("exercise_media").select("exercise_id").limit(1)).error).toBeNull();
  });
});

describe("sync with a real database", () => {
  it("uploads a photo with a link, then its removal, with the real outbox", async () => {
    const id = `it-${randomUUID()}`;
    await saveExerciseMedia(id, { photo: PHOTO, video_url: TIKTOK }, async () => null);
    await goOnlineAndFlush();
    expect((await stored(alice, id))?.[0]).toMatchObject({ photo: PHOTO, video_url: TIKTOK });
    net.onLine = false;
    await removeExerciseMedia(id);
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
    expect((await stored(alice, id))?.[0]).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
  });

  it("pulls another device's picture and removal, and never brings back an older picture", async () => {
    const a = `it-${randomUUID()}`;
    const b = `it-${randomUUID()}`;
    await admin.from("exercise_media").insert([
      { ...media(a, { thumbnail_url: COVER, video_url: TIKTOK }, "2026-12-02T10:00:00Z"), user_id: alice.id },
      { ...media(b, {}, "2026-12-02T10:00:00Z"), user_id: alice.id },
    ]);
    await db.exercise_media.put(media(b, { photo: PHOTO }, "2026-12-01T10:00:00.000Z") as Parameters<typeof db.exercise_media.put>[0]);
    net.onLine = true;
    await pullTables();
    expect(await db.exercise_media.get(a)).toMatchObject({ thumbnail_url: COVER, video_url: TIKTOK });
    expect((await db.exercise_media.get(b))?.photo).toBeNull();
  });
});
