import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createUser, deleteUser, type TestUser } from "./local";

// Soft delete of the user's own exercises (migration 0010) with the real sync
// code and a real database: a deleted exercise that a finished workout used is
// kept on the server with deleted_at (no 23503, nothing stuck), another device
// drops it on pull, a stuck delete from before resolves, and only the owner can
// mark a row deleted.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, enqueue, flush, pendingCount, pullTables, retryDeadLetters, DEAD_LETTER_KEY, MAX_DEAD_LETTER_TRIES } = await import("@/lib/offline/sync");
const { createCustomExercise, deleteCustomExercise } = await import("@/lib/customExercises");

let alice: TestUser;
let bob: TestUser;
const catalogueId = `it-${randomUUID()}`;

/** Let the sync pass a write queued offline started finish first, or flush() returns that (offline) pass. */
async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
  expect(await deadLetters()).toEqual([]);
  expect(await pendingCount()).toBe(0);
}

/** A custom exercise and a finished workout that used it, both on the server. */
async function usedExercise() {
  const ex = await createCustomExercise({ name: "IT sissy squat", muscle_groups: ["Quads"] });
  const ids = { workout: randomUUID(), we: randomUUID(), set: randomUUID() };
  await enqueue([
    { table: "workouts", op: "upsert", row: { id: ids.workout, started_at: new Date(Date.now() - 3600_000).toISOString(), ended_at: new Date().toISOString(), notes: null, routine_id: null } },
    { table: "workout_exercises", op: "upsert", row: { id: ids.we, workout_id: ids.workout, exercise_id: ex.id, position: 0 } },
    { table: "sets", op: "upsert", row: { id: ids.set, workout_exercise_id: ids.we, set_no: 1, reps: 10, weight: 20, is_warmup: false, rir: null, completed_at: new Date().toISOString() } },
  ]);
  await goOnlineAndFlush();
  net.onLine = false;
  return { ex, ids };
}

const serverRow = async (id: string) => (await admin.from("exercises").select("id, name, owner_id, deleted_at").eq("id", id)).data?.[0];

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  holder.client = alice.client;
  const { error } = await admin.from("exercises").insert({ id: catalogueId, name: "IT catalogue press", tiktok_url: "https://example.test" });
  if (error) throw error;
});

beforeEach(async () => {
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterAll(async () => {
  await deleteUser(alice);
  await deleteUser(bob);
  await admin.from("exercises").delete().eq("id", catalogueId);
  vi.unstubAllGlobals();
});

describe("deleting a custom exercise used by a finished workout", () => {
  it("keeps the row with deleted_at and the workout's sets; nothing is dead-lettered", async () => {
    const { ex, ids } = await usedExercise();
    await deleteCustomExercise(ex.id);
    await goOnlineAndFlush();
    const row = await serverRow(ex.id);
    expect(row).toMatchObject({ name: "IT sissy squat", owner_id: alice.id });
    expect(row?.deleted_at).not.toBeNull();
    expect((await admin.from("workout_exercises").select("exercise_id").eq("id", ids.we)).data).toEqual([{ exercise_id: ex.id }]);
    expect((await admin.from("sets").select("id").eq("id", ids.set)).data).toHaveLength(1);
  });

  it("another device drops it on pull and never re-adds it", async () => {
    const { ex } = await usedExercise();
    const kept = await createCustomExercise({ name: "IT kept" });
    await deleteCustomExercise(ex.id);
    await goOnlineAndFlush();
    // A second device: an empty local store that still had the exercise.
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.custom_exercises.put({ ...kept, id: ex.id, name: "IT sissy squat" });
    expect(await pullTables()).toBe(true);
    expect(await db.custom_exercises.get(ex.id)).toBeUndefined();
    expect(await db.custom_exercises.get(kept.id)).toMatchObject({ name: "IT kept" });
  });

  it("a delete stuck from before (23503 dead letter past the retry cap) resolves on the next app start", async () => {
    const { ex } = await usedExercise();
    await db.custom_exercises.delete(ex.id);
    await db.meta.put({
      key: DEAD_LETTER_KEY,
      value: [{ id: "legacy", table: "exercises", op: "delete", row: { id: ex.id }, code: "23503", message: "fk", at: "t", tries: MAX_DEAD_LETTER_TRIES }],
    });
    net.onLine = true;
    expect(await retryDeadLetters()).toBe(1);
    await vi.waitFor(async () => expect(await pendingCount()).toBe(0));
    await flush();
    expect(await deadLetters()).toEqual([]);
    expect((await serverRow(ex.id))?.deleted_at).not.toBeNull();
  });

  it("editing it again (or restoring a backup) clears deleted_at", async () => {
    const { ex } = await usedExercise();
    await deleteCustomExercise(ex.id);
    await goOnlineAndFlush();
    net.onLine = false;
    await enqueue([{ table: "exercises", op: "upsert", row: { ...ex } }]);
    await goOnlineAndFlush();
    expect((await serverRow(ex.id))?.deleted_at).toBeNull();
  });
});

describe("row-level security", () => {
  it("only the owner can mark a custom exercise deleted, and no one can mark a catalogue exercise", async () => {
    const { ex } = await usedExercise();
    await bob.client.from("exercises").update({ deleted_at: new Date().toISOString() }).eq("id", ex.id);
    expect((await serverRow(ex.id))?.deleted_at).toBeNull();
    await alice.client.from("exercises").update({ deleted_at: new Date().toISOString() }).eq("id", catalogueId);
    expect((await serverRow(catalogueId))?.deleted_at).toBeNull();
  });
});
