import "fake-indexeddb/auto";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// next_targets (migration 0012): owner-only access, the later change wins in
// the database whatever order devices upload in, a clear (no target) is kept,
// the shape and size checks, account deletion, and the real sync code
// uploading and pulling a target.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, flush, pendingCount, pullTables } = await import("@/lib/offline/sync");
const { nextTargetMap, setNextTarget, undoNextTarget } = await import("@/lib/nextTarget");

let alice: TestUser;
let bob: TestUser;
let carol: TestUser | undefined;

const T = { sets: 3, reps: 8, weight: 55, reason: "r" };
const target = (weight: number, set_at: string) => ({ ...T, weight, set_at });
const row = (exercise_id: string, weight: number | null, updated_at: string) => ({ exercise_id, target: weight === null ? null : target(weight, updated_at), updated_at });
let n = 0;
/** An exercise id no other test uses (one row per user and exercise). */
const freshId = () => `itest-lift-${Date.now()}-${n++}`;
async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
}
const stored = async (user: TestUser, id: string) => (await admin.from("next_targets").select("target, updated_at").eq("user_id", user.id).eq("exercise_id", id)).data;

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
  await deleteUser(carol);
  vi.unstubAllGlobals();
});

describe("row-level security", () => {
  it("the owner can write and read a target, with user_id filled from the session", async () => {
    const id = freshId();
    expect((await alice.client.from("next_targets").insert(row(id, 55, "2026-12-22T12:00:00Z"))).error).toBeNull();
    expect((await admin.from("next_targets").select("user_id").eq("exercise_id", id)).data).toEqual([{ user_id: alice.id }]);
    expect((await alice.client.from("next_targets").select("exercise_id").eq("exercise_id", id)).data).toEqual([{ exercise_id: id }]);
  });

  it("another account cannot read, change, delete or write the owner's targets", async () => {
    const id = freshId();
    await alice.client.from("next_targets").upsert({ ...row(id, 55, "2026-12-22T12:00:00Z"), user_id: alice.id });
    expect((await bob.client.from("next_targets").select("exercise_id").eq("user_id", alice.id)).data).toEqual([]);
    await bob.client.from("next_targets").update({ target: null, updated_at: "2027-01-01T00:00:00Z" }).eq("user_id", alice.id);
    await bob.client.from("next_targets").delete().eq("user_id", alice.id);
    expect((await stored(alice, id))?.[0].target).toMatchObject({ weight: 55 });
    const { error } = await bob.client.from("next_targets").insert({ ...row(freshId(), 60, "2026-12-22T12:00:00Z"), user_id: alice.id });
    expect(error?.code).toBe("42501");
  });

  it("each account has its own row for the same lift, and a signed-out visitor sees none", async () => {
    const id = freshId();
    expect((await alice.client.from("next_targets").upsert({ ...row(id, 55, "2026-12-22T12:00:00Z"), user_id: alice.id })).error).toBeNull();
    expect((await bob.client.from("next_targets").upsert({ ...row(id, 70, "2026-12-22T11:00:00Z"), user_id: bob.id })).error).toBeNull();
    expect((await stored(alice, id))?.[0].target).toMatchObject({ weight: 55 });
    expect((await stored(bob, id))?.[0].target).toMatchObject({ weight: 70 });
    expect((await anonClient().from("next_targets").select("exercise_id")).data ?? []).toEqual([]);
  });
});

describe("the database rules", () => {
  it("an older or same-time upsert arriving last is ignored; a newer one applies, a clear included", async () => {
    const id = freshId();
    const up = (weight: number | null, at: string) => alice.client.from("next_targets").upsert({ ...row(id, weight, at), user_id: alice.id });
    expect((await up(60, "2026-12-22T12:00:00Z")).error).toBeNull();
    expect((await up(null, "2026-12-22T11:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].target).toMatchObject({ weight: 60 });
    expect((await up(40, "2026-12-22T12:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].target).toMatchObject({ weight: 60 });
    expect((await up(null, "2026-12-22T13:00:00Z")).error).toBeNull();
    expect((await stored(alice, id))?.[0].target).toBeNull();
  });

  it("refuses a target that is not an object or is too big, and an empty exercise id", async () => {
    const up = (r: Record<string, unknown>) => alice.client.from("next_targets").insert({ exercise_id: freshId(), updated_at: "2026-12-22T12:00:00Z", ...r });
    expect((await up({ target: [1, 2] })).error?.code).toBe("23514");
    expect((await up({ target: "x" })).error?.code).toBe("23514");
    expect((await up({ target: { ...T, reason: randomBytes(20_000).toString("hex") } })).error?.code).toBe("23514");
    expect((await up({ target: null, exercise_id: "" })).error?.code).toBe("23514");
  });

  it("deleting the account removes its targets", async () => {
    carol = await createUser();
    const id = freshId();
    expect((await carol.client.from("next_targets").insert(row(id, 55, "2026-12-22T12:00:00Z"))).error).toBeNull();
    await deleteUser(carol);
    expect((await admin.from("next_targets").select("exercise_id").eq("user_id", carol.id)).data).toEqual([]);
    carol = undefined;
  });
});

describe("sync with a real database", () => {
  it("uploads Use with the real outbox, and Undo's clear replaces it", async () => {
    const id = freshId();
    const t = await setNextTarget(id, T);
    await goOnlineAndFlush();
    expect((await stored(alice, id))?.[0].target).toEqual(t);
    net.onLine = false;
    await undoNextTarget(id, t.set_at);
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
    expect((await stored(alice, id))?.[0].target).toBeNull();
  });

  it("pulls another device's target and clear, and never brings back an older one", async () => {
    const a = freshId();
    const b = freshId();
    const c = freshId();
    await admin.from("next_targets").insert([
      { ...row(a, 50, "2026-12-22T12:00:00Z"), user_id: alice.id },
      { ...row(b, 50, "2026-12-22T11:00:00Z"), user_id: alice.id },
      { ...row(c, null, "2026-12-22T13:00:00Z"), user_id: alice.id },
    ]);
    await db.next_targets.put(row(b, 60, "2026-12-22T12:00:00.000Z") as never);
    await db.next_targets.put(row(c, 60, "2026-12-22T12:00:00.000Z") as never);
    net.onLine = true;
    await pullTables();
    const map = (await nextTargetMap()) as Record<string, { weight: number }>;
    expect(map[a]?.weight).toBe(50);
    expect(map[b]?.weight).toBe(60);
    expect(map[c]).toBeUndefined();
  });
});
