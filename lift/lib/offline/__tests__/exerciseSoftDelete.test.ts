import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Deleting one of the user's own exercises (migration 0010): flush sends a soft
// delete (deleted_at) so finished workouts keep a real row to point at, pull
// removes it on every device, and a server without 0010 falls back to the old
// behaviour. Also the stuck legacy delete (23503) from before this change.
// In-memory fake Supabase with the exercises foreign key; no live service.

import type { CustomExerciseRow } from "../db";

type Row = Record<string, unknown>;

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    calls: [] as string[],
    /** Migration 0010 applied (exercises.deleted_at exists). */
    hasDeletedAt: true,
    /** Tables whose select fails with a non-column error. */
    failSelect: new Set<string>(),
  };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const noColumn = (code: string) => ({ error: { code, message: code === "42703" ? "column exercises.deleted_at does not exist" : "Could not find the 'deleted_at' column of 'exercises' in the schema cache" }, status: 400 });
  // workout_exercises.exercise_id references exercises(id) with no cascade (0001).
  const used = (id: string) => [...table("workout_exercises").values()].some((r) => r.exercise_id === id);
  const query = (name: string, columns: string, filters: [string, unknown][] = []): Record<string, unknown> => ({
    eq: (c: string, v: unknown) => query(name, columns, [...filters, [c, v]]),
    in: () => query(name, columns, filters),
    gte: () => query(name, columns, filters),
    order: () => query(name, columns, filters),
    then: (ok: (v: unknown) => unknown) => {
      state.calls.push(`select ${name}${columns.includes("deleted_at") ? " +deleted_at" : ""}`);
      if (state.failSelect.has(name)) return Promise.resolve({ data: null, error: { code: "PGRST000", message: "boom" } }).then(ok);
      if (name === "exercises" && !state.hasDeletedAt && columns.includes("deleted_at")) return Promise.resolve({ data: null, ...noColumn("42703") }).then(ok);
      const rows = [...table(name).values()].filter((r) => filters.every(([c, v]) => r[c] === v));
      return Promise.resolve({ data: rows.map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : { ...r })), error: null }).then(ok);
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (columns = "") => query(name, columns),
      upsert: async (row: Record<string, unknown>) => {
        state.calls.push(`upsert ${name} ${row.id}${"deleted_at" in row ? " +deleted_at" : ""}`);
        if (name === "exercises" && !state.hasDeletedAt && "deleted_at" in row) return noColumn("PGRST204");
        table(name).set(row.id as string, { ...table(name).get(row.id as string), ...row });
        return { error: null, status: 201 };
      },
      update: (patch: Record<string, unknown>) => ({
        eq: async (_c: string, id: string) => {
          state.calls.push(`update ${name} ${id}`);
          if (name === "exercises" && !state.hasDeletedAt && "deleted_at" in patch) return noColumn("PGRST204");
          const cur = table(name).get(id);
          // Row-level security: only the user's own rows; no row is not an error.
          if (cur && cur.owner_id === state.uid) table(name).set(id, { ...cur, ...patch });
          return { error: null, status: 204 };
        },
      }),
      delete: () => ({
        eq: async (_c: string, id: string) => {
          state.calls.push(`delete ${name} ${id}`);
          if (name === "exercises" && used(id)) {
            return { error: { code: "23503", message: 'update or delete on table "exercises" violates foreign key constraint "workout_exercises_exercise_id_fkey"' }, status: 409 };
          }
          table(name).delete(id);
          return { error: null, status: 204 };
        },
      }),
    }),
  };
  return { state, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { flush, pullTables, deadLetters, retryDeadLetters, pendingCount, DEAD_LETTER_KEY, MAX_DEAD_LETTER_TRIES } = await import("../sync");
const { createCustomExercise, deleteCustomExercise } = await import("../../customExercises");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const idle = () => new Promise((r) => setTimeout(r, 0));
const put = (t: string, row: Row) => server.table(t).set(row.id as string, row);

/** Let the offline pass started by a write settle, then go online and send everything. */
async function onlineFlush() {
  await idle();
  net.onLine = true;
  await flush();
  await idle();
  await flush();
}

/** A custom exercise uploaded to the server and used by a finished workout there. */
async function usedExercise() {
  const ex = await createCustomExercise({ name: "Sissy squat", muscle_groups: ["Quads"] });
  await onlineFlush();
  put("workout_exercises", { id: "we1", workout_id: "w1", exercise_id: ex.id, position: 0 });
  net.onLine = false;
  server.state.calls.length = 0;
  return ex;
}

beforeEach(async () => {
  server.state.tables.clear();
  server.state.calls.length = 0;
  server.state.hasDeletedAt = true;
  server.state.failSelect.clear();
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("flush sends a custom exercise delete as a soft delete", () => {
  it("an exercise used by a finished workout: the row stays, marked deleted, and nothing is stuck", async () => {
    const ex = await usedExercise();
    await deleteCustomExercise(ex.id);
    await onlineFlush();
    expect(server.state.calls).toContain(`update exercises ${ex.id}`);
    expect(server.state.calls.some((c) => c.startsWith("delete exercises"))).toBe(false);
    expect(server.table("exercises").get(ex.id)).toMatchObject({ name: "Sissy squat", owner_id: UID });
    expect(server.table("exercises").get(ex.id)!.deleted_at).toEqual(expect.any(String));
    expect(server.table("workout_exercises").get("we1")).toMatchObject({ exercise_id: ex.id });
    expect(await deadLetters()).toEqual([]);
    expect(await pendingCount()).toBe(0);
  });

  it("the exercise is still gone locally, and the queued item stays a delete (ordering and dead-letter rules unchanged)", async () => {
    const ex = await usedExercise();
    await deleteCustomExercise(ex.id);
    expect(await db.custom_exercises.get(ex.id)).toBeUndefined();
    expect((await db.outbox.toArray()).map((o) => [o.table, o.op, o.row.id])).toEqual([["exercises", "delete", ex.id]]);
  });

  it("deleted_at is the time the delete was made on the device", async () => {
    const ex = await usedExercise();
    await deleteCustomExercise(ex.id);
    const at = (await db.outbox.toArray())[0].created_at;
    await onlineFlush();
    expect(server.table("exercises").get(ex.id)!.deleted_at).toBe(at);
  });

  it("a later upsert of the same exercise (an edit elsewhere, a restored backup) brings it back", async () => {
    const ex = await usedExercise();
    await deleteCustomExercise(ex.id);
    await onlineFlush();
    net.onLine = false;
    await db.outbox.add({ table: "exercises", op: "upsert", row: { ...ex }, created_at: "t" });
    await onlineFlush();
    expect(server.table("exercises").get(ex.id)!.deleted_at).toBeNull();
  });
});

describe("a server without migration 0010", () => {
  beforeEach(() => {
    server.state.hasDeletedAt = false;
  });

  it("an upsert is sent again without deleted_at and is not dead-lettered", async () => {
    const ex = await createCustomExercise({ name: "Cable fly" });
    await onlineFlush();
    expect(server.state.calls).toEqual([`upsert exercises ${ex.id} +deleted_at`, `upsert exercises ${ex.id}`]);
    expect(server.table("exercises").get(ex.id)).toMatchObject({ name: "Cable fly", owner_id: UID });
    expect("deleted_at" in server.table("exercises").get(ex.id)!).toBe(false);
    expect(await deadLetters()).toEqual([]);
  });

  it("an unused exercise falls back to the hard delete, as before", async () => {
    const ex = await createCustomExercise({ name: "Cable fly" });
    await onlineFlush();
    net.onLine = false;
    server.state.calls.length = 0;
    await deleteCustomExercise(ex.id);
    await onlineFlush();
    expect(server.state.calls).toEqual([`update exercises ${ex.id}`, `delete exercises ${ex.id}`]);
    expect(server.table("exercises").has(ex.id)).toBe(false);
    expect(await deadLetters()).toEqual([]);
  });

  it("a used exercise is dead-lettered (23503) without holding back the rest of the queue", async () => {
    const ex = await usedExercise();
    await deleteCustomExercise(ex.id);
    await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "m1", type: "weight", value: 80, date: "2026-12-01" }, created_at: "t" });
    await onlineFlush();
    expect(server.table("measurements").get("m1")).toMatchObject({ value: 80 });
    expect(server.table("exercises").has(ex.id)).toBe(true);
    expect((await deadLetters()).map((d) => [d.table, d.op, d.row.id, d.code])).toEqual([["exercises", "delete", ex.id, "23503"]]);
    expect(await pendingCount()).toBe(0);
  });
});

describe("a delete stuck from before this change (legacy 23503 dead letter)", () => {
  const legacy = (id: string, tries: number) => ({ id: `l-${id}`, table: "exercises", op: "delete", row: { id }, code: "23503", message: "fk", at: "t", tries });

  it("is re-sent on app start even past the retry cap and resolves as a soft delete once 0010 is applied", async () => {
    const ex = await usedExercise();
    await db.custom_exercises.delete(ex.id);
    await db.outbox.clear();
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [legacy(ex.id, MAX_DEAD_LETTER_TRIES + 3)] });
    net.onLine = true;
    expect(await retryDeadLetters()).toBe(1);
    await vi.waitFor(async () => expect(await pendingCount()).toBe(0));
    await flush();
    expect(await deadLetters()).toEqual([]);
    expect(server.table("exercises").get(ex.id)!.deleted_at).toEqual(expect.any(String));
  });

  it("other letters at the cap are still not re-sent", async () => {
    await db.meta.put({
      key: DEAD_LETTER_KEY,
      value: [{ id: "l-m", table: "measurements", op: "upsert", row: { id: "m1" }, code: "23502", message: "x", at: "t", tries: MAX_DEAD_LETTER_TRIES }],
    });
    expect(await retryDeadLetters()).toBe(0);
    expect(await deadLetters()).toHaveLength(1);
  });

  it("a legacy delete still in the outbox is sent as a soft delete", async () => {
    const ex = await usedExercise();
    await db.custom_exercises.delete(ex.id);
    await db.outbox.add({ table: "exercises", op: "delete", row: { id: ex.id }, created_at: "2026-11-30T09:00:00.000Z" });
    await onlineFlush();
    expect(server.table("exercises").get(ex.id)!.deleted_at).toBe("2026-11-30T09:00:00.000Z");
    expect(await deadLetters()).toEqual([]);
  });

  it("on a server still without 0010 it goes back to the list and is tried again next start", async () => {
    server.state.hasDeletedAt = false;
    const ex = await usedExercise();
    await db.outbox.clear();
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [legacy(ex.id, MAX_DEAD_LETTER_TRIES)] });
    net.onLine = true;
    expect(await retryDeadLetters()).toBe(1);
    await vi.waitFor(async () => expect(await deadLetters()).toHaveLength(1));
    expect((await deadLetters())[0]).toMatchObject({ table: "exercises", op: "delete", code: "23503", tries: MAX_DEAD_LETTER_TRIES + 1 });
    expect(await retryDeadLetters()).toBe(1);
  });
});

describe("pullTables and deleted custom exercises", () => {
  const live = (id: string, o: Row = {}) => ({ id, name: `Ex ${id}`, owner_id: UID, tiktok_url: "", ...o });
  const local = (id: string): CustomExerciseRow => ({
    id,
    name: `Ex ${id}`,
    muscle_groups: [],
    secondary_groups: [],
    equipment: "Other",
    category: "strength",
    mechanic: null,
    force: null,
    level: "beginner",
    instructions: [],
    image_urls: [],
    tiktok_url: "",
    custom: true,
  });

  it("an exercise deleted on another device is removed here and never re-added", async () => {
    await db.custom_exercises.bulkPut([local("custom-gone"), local("custom-kept")]);
    put("exercises", live("custom-gone", { deleted_at: "2026-12-01T10:00:00Z" }));
    put("exercises", live("custom-kept", { deleted_at: null }));
    put("exercises", live("custom-new"));
    put("exercises", live("custom-theirs", { owner_id: "someone-else", deleted_at: null }));
    net.onLine = true;
    await pullTables();
    expect((await db.custom_exercises.toArray()).map((c) => c.id).sort()).toEqual(["custom-kept", "custom-new"]);
    await pullTables();
    expect(await db.custom_exercises.get("custom-gone")).toBeUndefined();
  });

  it("a server without 0010 still returns the exercises (no deleted_at asked the second time)", async () => {
    server.state.hasDeletedAt = false;
    put("exercises", live("custom-1"));
    net.onLine = true;
    await pullTables();
    expect(server.state.calls.filter((c) => c.startsWith("select exercises"))).toEqual(["select exercises +deleted_at", "select exercises"]);
    expect((await db.custom_exercises.toArray()).map((c) => c.id)).toEqual(["custom-1"]);
  });

  it("any other error skips the exercises: no fallback that could bring a deleted one back", async () => {
    await db.custom_exercises.put(local("custom-local"));
    server.state.failSelect.add("exercises");
    put("exercises", live("custom-gone", { deleted_at: "2026-12-01T10:00:00Z" }));
    net.onLine = true;
    await pullTables();
    expect(server.state.calls.filter((c) => c.startsWith("select exercises"))).toEqual(["select exercises +deleted_at"]);
    expect(await db.custom_exercises.get("custom-gone")).toBeUndefined();
    expect(await db.custom_exercises.get("custom-local")).toBeDefined();
  });
});
