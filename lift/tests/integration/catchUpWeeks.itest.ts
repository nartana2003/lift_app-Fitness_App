import "fake-indexeddb/auto";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// catch_up_weeks (migration 0009): owner-only access, the later change wins in
// the database whatever order devices upload in, the size and shape checks,
// account deletion, and the real sync code uploading and pulling a week.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, flush, pendingCount, pullTables } = await import("@/lib/offline/sync");
const { saveSwap } = await import("@/lib/catchUpWeek");

let alice: TestUser;
let bob: TestUser;
let carol: TestUser | undefined;

const data = (pick: string) => ({ plan: null, swaps: { "2026-10-16|curl": pick }, added: {}, done: [] });
const week = (w: string, pick: string, updated_at: string) => ({ week: w, data: data(pick), updated_at });
let n = 0;
/** A week no other test uses (one row per user and week). */
const freshWeek = () => new Date(Date.UTC(2030, 0, 7 + 7 * n++)).toISOString().slice(0, 10);
async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
}
const stored = async (user: TestUser, w: string) => (await admin.from("catch_up_weeks").select("data, updated_at").eq("user_id", user.id).eq("week", w)).data;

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
  it("the owner can write and read a week, with user_id filled from the session", async () => {
    const w = freshWeek();
    expect((await alice.client.from("catch_up_weeks").insert(week(w, "hammer", "2026-10-14T10:00:00Z"))).error).toBeNull();
    expect((await admin.from("catch_up_weeks").select("user_id").eq("week", w)).data).toEqual([{ user_id: alice.id }]);
    expect((await alice.client.from("catch_up_weeks").select("week").eq("week", w)).data).toEqual([{ week: w }]);
  });

  it("another account cannot read, change, delete or write the owner's weeks", async () => {
    const w = freshWeek();
    await alice.client.from("catch_up_weeks").upsert({ ...week(w, "hammer", "2026-10-14T10:00:00Z"), user_id: alice.id });
    expect((await bob.client.from("catch_up_weeks").select("week").eq("user_id", alice.id)).data).toEqual([]);
    await bob.client.from("catch_up_weeks").update({ data: data("bob"), updated_at: "2027-01-01T00:00:00Z" }).eq("user_id", alice.id);
    await bob.client.from("catch_up_weeks").delete().eq("user_id", alice.id);
    expect((await stored(alice, w))?.[0].data).toEqual(data("hammer"));
    const { error } = await bob.client.from("catch_up_weeks").insert({ ...week(freshWeek(), "bob", "2026-10-14T10:00:00Z"), user_id: alice.id });
    expect(error?.code).toBe("42501");
  });

  it("each account has its own row for the same week, and a signed-out visitor sees none", async () => {
    const w = freshWeek();
    expect((await alice.client.from("catch_up_weeks").upsert({ ...week(w, "a", "2026-10-14T10:00:00Z"), user_id: alice.id })).error).toBeNull();
    expect((await bob.client.from("catch_up_weeks").upsert({ ...week(w, "b", "2026-10-14T09:00:00Z"), user_id: bob.id })).error).toBeNull();
    expect((await stored(alice, w))?.[0].data).toEqual(data("a"));
    expect((await stored(bob, w))?.[0].data).toEqual(data("b"));
    expect((await anonClient().from("catch_up_weeks").select("week")).data ?? []).toEqual([]);
  });
});

describe("the database rules", () => {
  it("an older or same-time upsert arriving last is ignored; a newer one applies", async () => {
    const w = freshWeek();
    const up = (pick: string, at: string) => alice.client.from("catch_up_weeks").upsert({ ...week(w, pick, at), user_id: alice.id });
    expect((await up("newer", "2026-10-15T10:00:00Z")).error).toBeNull();
    expect((await up("older", "2026-10-14T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, w))?.[0].data).toEqual(data("newer"));
    expect((await up("same time", "2026-10-15T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, w))?.[0].data).toEqual(data("newer"));
    expect((await up("newest", "2026-10-16T10:00:00Z")).error).toBeNull();
    expect((await stored(alice, w))?.[0].data).toEqual(data("newest"));
  });

  it("refuses data that is not an object or is too big, and a week that is not a date", async () => {
    const up = (row: Record<string, unknown>) => alice.client.from("catch_up_weeks").insert({ week: freshWeek(), updated_at: "2026-10-14T10:00:00Z", ...row });
    expect((await up({ data: [1, 2] })).error?.code).toBe("23514");
    expect((await up({ data: { big: randomBytes(150_000).toString("hex") } })).error?.code).toBe("23514");
    expect((await up({ data: {}, week: "soon" })).error?.code).toBe("22007");
  });

  it("deleting the account removes its weeks", async () => {
    carol = await createUser();
    const w = freshWeek();
    expect((await carol.client.from("catch_up_weeks").insert(week(w, "c", "2026-10-14T10:00:00Z"))).error).toBeNull();
    await deleteUser(carol);
    expect((await admin.from("catch_up_weeks").select("week").eq("user_id", carol.id)).data).toEqual([]);
    carol = undefined;
  });
});

describe("sync with a real database", () => {
  it("uploads a week with the real outbox, and a later change replaces it", async () => {
    const w = freshWeek();
    await saveSwap(w, "2026-10-16", "curl", "hammer");
    await goOnlineAndFlush();
    expect((await stored(alice, w))?.[0].data).toEqual(data("hammer"));
    net.onLine = false;
    await saveSwap(w, "2026-10-16", "curl", "preacher");
    await goOnlineAndFlush();
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
    expect((await stored(alice, w))?.[0].data).toEqual(data("preacher"));
  });

  it("pulls another device's week and never brings back an older one", async () => {
    const a = freshWeek();
    const b = freshWeek();
    await admin.from("catch_up_weeks").insert([
      { ...week(a, "phone", "2026-10-15T10:00:00Z"), user_id: alice.id },
      { ...week(b, "phone", "2026-10-14T10:00:00Z"), user_id: alice.id },
    ]);
    await db.catch_up_weeks.put(week(b, "here", "2026-10-15T10:00:00.000Z"));
    net.onLine = true;
    await pullTables();
    expect((await db.catch_up_weeks.get(a))?.data).toEqual(data("phone"));
    expect((await db.catch_up_weeks.get(b))?.data).toEqual(data("here"));
  });
});
