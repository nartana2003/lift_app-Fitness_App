import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// exercise_renames (migration 0006): owner-only access, the later change wins
// in the database whatever order devices upload in, and the real sync code
// uploads, resets and pulls renames.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, flush, pendingCount, pullTables } = await import("@/lib/offline/sync");
const { renameExercise } = await import("@/lib/renames");

let alice: TestUser;
let bob: TestUser;
const catalogueId = `it-${randomUUID()}`;
const customId = `custom-${randomUUID()}`;

const rename = (exercise_id: string, name: string | null, updated_at: string) => ({ exercise_id, name, updated_at });
/** Let the sync pass a write queued offline started finish first, or flush() returns that (offline) pass. */
async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
}
const stored = async (user: TestUser, exercise_id: string) =>
  (await admin.from("exercise_renames").select("name, updated_at").eq("user_id", user.id).eq("exercise_id", exercise_id)).data;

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
  it("the owner can write and read renames of catalogue and custom ids that are not in the exercises table", async () => {
    const { error } = await alice.client.from("exercise_renames").upsert([
      { ...rename(catalogueId, "Alice press", "2026-12-01T10:00:00Z"), user_id: alice.id },
      { ...rename(customId, "Alice fly", "2026-12-01T10:00:00Z"), user_id: alice.id },
    ]);
    expect(error).toBeNull();
    const { data } = await alice.client.from("exercise_renames").select("exercise_id").order("exercise_id");
    expect(data?.map((r) => r.exercise_id).sort()).toEqual([catalogueId, customId].sort());
  });

  it("fills user_id from the session when it is left out", async () => {
    const id = `it-${randomUUID()}`;
    expect((await alice.client.from("exercise_renames").insert(rename(id, "Default owner", "2026-12-01T10:00:00Z"))).error).toBeNull();
    expect((await admin.from("exercise_renames").select("user_id").eq("exercise_id", id)).data).toEqual([{ user_id: alice.id }]);
  });

  it("another account cannot read, change or delete them", async () => {
    expect((await bob.client.from("exercise_renames").select("exercise_id").eq("user_id", alice.id)).data).toEqual([]);
    await bob.client.from("exercise_renames").update({ name: "Bob" }).eq("user_id", alice.id);
    await bob.client.from("exercise_renames").delete().eq("user_id", alice.id);
    expect(await stored(alice, catalogueId)).toEqual([{ name: "Alice press", updated_at: "2026-12-01T10:00:00+00:00" }]);
  });

  it("another account cannot write a row in the owner's name", async () => {
    const { error } = await bob.client.from("exercise_renames").insert({ ...rename(`it-${randomUUID()}`, "Bob", "2026-12-05T10:00:00Z"), user_id: alice.id });
    expect(error?.code).toBe("42501");
  });

  it("each account has its own row for the same exercise", async () => {
    const { error } = await bob.client.from("exercise_renames").upsert({ ...rename(catalogueId, "Bob press", "2026-12-01T09:00:00Z"), user_id: bob.id });
    expect(error).toBeNull();
    expect(await stored(bob, catalogueId)).toEqual([{ name: "Bob press", updated_at: "2026-12-01T09:00:00+00:00" }]);
    expect(await stored(alice, catalogueId)).toEqual([{ name: "Alice press", updated_at: "2026-12-01T10:00:00+00:00" }]);
  });

  it("a signed-out visitor sees none", async () => {
    const { data } = await anonClient().from("exercise_renames").select("exercise_id");
    expect(data ?? []).toEqual([]);
  });
});

describe("the later change wins in the database", () => {
  it("an older or same-time upsert arriving last is ignored; a newer one applies", async () => {
    const id = `it-${randomUUID()}`;
    const up = (name: string | null, at: string) => alice.client.from("exercise_renames").upsert({ ...rename(id, name, at), user_id: alice.id });
    expect((await up("Newer", "2026-12-02T10:00:00Z")).error).toBeNull();
    expect((await up("Older", "2026-12-01T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].name).toBe("Newer");
    expect((await up(null, "2026-12-03T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].name).toBeNull();
    expect((await up("Stale", "2026-12-02T12:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].name).toBeNull();
    // A tie keeps the stored row (pulling clients take the server row on a tie too).
    expect((await up("Same time", "2026-12-03T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].name).toBeNull();
  });

  it("the API roles can reach the table (grants in 0006)", async () => {
    expect((await alice.client.from("exercise_renames").select("exercise_id").limit(1)).error).toBeNull();
    expect((await admin.from("exercise_renames").select("exercise_id").limit(1)).error).toBeNull();
  });
});

describe("sync with a real database", () => {
  it("uploads a rename and its reset with the real outbox", async () => {
    const id = `it-${randomUUID()}`;
    await renameExercise(id, "Synced press");
    await goOnlineAndFlush();
    expect((await stored(alice, id))?.[0].name).toBe("Synced press");
    net.onLine = false;
    await renameExercise(id, null);
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
    expect((await stored(alice, id))?.[0].name).toBeNull();
  });

  it("pulls another device's rename and reset, and never resurrects an older name", async () => {
    const a = `it-${randomUUID()}`;
    const b = `it-${randomUUID()}`;
    await admin.from("exercise_renames").insert([
      { ...rename(a, "From phone", "2026-12-02T10:00:00Z"), user_id: alice.id },
      { ...rename(b, null, "2026-12-02T10:00:00Z"), user_id: alice.id },
    ]);
    await db.exercise_renames.put(rename(b, "Old here", "2026-12-01T10:00:00.000Z"));
    net.onLine = true;
    await pullTables();
    expect((await db.exercise_renames.get(a))?.name).toBe("From phone");
    expect((await db.exercise_renames.get(b))?.name).toBeNull();
  });
});
