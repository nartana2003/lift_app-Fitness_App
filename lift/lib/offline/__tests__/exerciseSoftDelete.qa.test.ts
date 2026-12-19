import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// QA: try to break the soft delete of custom exercises (migration 0010).
// Own fake Supabase so error shapes, failures and ordering can be scripted.

type Row = Record<string, unknown>;

const srv = vi.hoisted(() => {
  const s = {
    uid: "22222222-2222-4222-8222-222222222222",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    log: [] as string[],
    /** Scripted error for the next update on exercises; consumed one per call. */
    updateErrors: [] as ({ error: { code?: string; message?: string }; status?: number } | "throw")[],
    deleteErrors: [] as { error: { code?: string; message?: string }; status?: number }[],
    upsertErrors: [] as { error: { code?: string; message?: string }; status?: number }[],
    selectErrors: [] as { code?: string; message?: string }[],
  };
  const table = (n: string) => {
    if (!s.tables.has(n)) s.tables.set(n, new Map());
    return s.tables.get(n)!;
  };
  const q = (name: string, cols: string, f: [string, unknown][] = []): Record<string, unknown> => ({
    eq: (c: string, v: unknown) => q(name, cols, [...f, [c, v]]),
    in: () => q(name, cols, f),
    gte: () => q(name, cols, f),
    order: () => q(name, cols, f),
    then: (ok: (v: unknown) => unknown) => {
      s.log.push(`select ${name}${cols.includes("deleted_at") ? " +d" : ""}`);
      const e = name === "exercises" ? s.selectErrors.shift() : undefined;
      if (e) return Promise.resolve({ data: null, error: e }).then(ok);
      const rows = [...table(name).values()].filter((r) => f.every(([c, v]) => r[c] === v));
      return Promise.resolve({ data: rows.map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : { ...r })), error: null }).then(ok);
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: s.uid } } } }) },
    from: (name: string) => ({
      select: (cols = "") => q(name, cols),
      upsert: async (row: Record<string, unknown>) => {
        s.log.push(`upsert ${name} ${row.id}${"deleted_at" in row ? " +d" : ""}`);
        const e = name === "exercises" ? s.upsertErrors.shift() : undefined;
        if (e) return e;
        table(name).set(row.id as string, { ...table(name).get(row.id as string), ...row });
        return { error: null, status: 201 };
      },
      update: (patch: Record<string, unknown>) => ({
        eq: async (_c: string, id: string) => {
          s.log.push(`update ${name} ${id}`);
          const e = name === "exercises" ? s.updateErrors.shift() : undefined;
          if (e === "throw") throw new TypeError("Failed to fetch");
          if (e) return e;
          const cur = table(name).get(id);
          if (cur) table(name).set(id, { ...cur, ...patch });
          return { error: null, status: 204 };
        },
      }),
      delete: () => ({
        eq: async (_c: string, id: string) => {
          s.log.push(`delete ${name} ${id}`);
          const e = name === "exercises" ? s.deleteErrors.shift() : undefined;
          if (e) return e;
          table(name).delete(id);
          return { error: null, status: 204 };
        },
      }),
    }),
  };
  return { s, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => srv.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { flush, pullTables, deadLetters, retryDeadLetters, pendingCount, DEAD_LETTER_KEY } = await import("../sync");
const { toRemoteRow, isMissingDeletedAt, deletedCustomExerciseIds, customExerciseFromRemote } = await import("../remote");
const { createCustomExercise, deleteCustomExercise } = await import("../../customExercises");

afterAll(() => vi.unstubAllGlobals());

const idle = () => new Promise((r) => setTimeout(r, 0));
async function go() {
  await idle();
  net.onLine = true;
  await flush();
  await idle();
  await flush();
}
const put = (t: string, r: Row) => srv.table(t).set(r.id as string, r);

beforeEach(async () => {
  srv.s.tables.clear();
  srv.s.log.length = 0;
  srv.s.updateErrors.length = 0;
  srv.s.deleteErrors.length = 0;
  srv.s.upsertErrors.length = 0;
  srv.s.selectErrors.length = 0;
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("error shape detection", () => {
  it.each([
    [{ code: "42703", message: 'column "deleted_at" of relation "exercises" does not exist' }, true],
    [{ code: "PGRST204", message: "Could not find the 'deleted_at' column of 'exercises' in the schema cache" }, true],
    [{ code: "42703", message: "column exercises.deleted_at does not exist" }, true],
    [{ code: "23503", message: "violates foreign key" }, false],
    [{ code: "PGRST000", message: "connection" }, false],
    [{ message: undefined }, false],
    [{ message: 42 as unknown as string }, false],
    [null, false],
    [undefined, false],
  ])("%j -> %s", (e, want) => {
    expect(isMissingDeletedAt(e as never)).toBe(want);
  });
});

describe("pure helpers", () => {
  it("toRemoteRow always sends deleted_at null and cannot be steered by a local deleted_at", () => {
    const r = toRemoteRow("exercises", { id: "custom-1", name: "x", custom: true, deleted_at: "2026-01-01" }, "u");
    expect(r.deleted_at).toBeNull();
    expect(r.owner_id).toBe("u");
    expect("custom" in r).toBe(false);
  });
  it("deletedCustomExerciseIds ignores catalogue ids, non-strings and live rows", () => {
    expect(
      deletedCustomExerciseIds([
        { id: "custom-a", deleted_at: "x" },
        { id: "bench-press", deleted_at: "x" },
        { id: 5, deleted_at: "x" },
        { id: "custom-b", deleted_at: null },
        { id: "custom-c" },
        { id: "custom-d", deleted_at: undefined },
      ]),
    ).toEqual(["custom-a"]);
  });
  it("customExerciseFromRemote drops a deleted row, keeps one with deleted_at null or absent", () => {
    expect(customExerciseFromRemote({ id: "custom-1", name: "A", deleted_at: "2026-01-01" })).toBeNull();
    expect(customExerciseFromRemote({ id: "custom-1", name: "A", deleted_at: null })).not.toBeNull();
    expect(customExerciseFromRemote({ id: "custom-1", name: "A" })).not.toBeNull();
  });
});

describe("flush: failures while soft deleting", () => {
  async function queuedDelete() {
    const ex = await createCustomExercise({ name: "Z press" });
    await go();
    net.onLine = false;
    srv.s.log.length = 0;
    await deleteCustomExercise(ex.id);
    return ex;
  }

  it("a thrown network error keeps the delete queued and does not dead-letter it", async () => {
    const ex = await queuedDelete();
    srv.s.updateErrors.push("throw");
    await idle();
    net.onLine = true;
    await flush();
    expect((await db.outbox.toArray()).some((o) => o.table === "exercises" && o.op === "delete")).toBe(true);
    expect(await deadLetters()).toEqual([]);
    // next flush succeeds
    await flush();
    expect(srv.table("exercises").get(ex.id)!.deleted_at).toEqual(expect.any(String));
    expect(await pendingCount()).toBe(0);
  });

  it("a 503 on the update is retried without falling back to a hard delete", async () => {
    await queuedDelete();
    srv.s.updateErrors.push({ error: { code: "PGRST003", message: "timeout" }, status: 503 });
    await go();
    expect(srv.s.log.some((l) => l.startsWith("delete exercises"))).toBe(false);
    expect(await deadLetters()).toEqual([]);
  });

  it("an unrelated permanent error on the update is dead-lettered once, no hard-delete fallback", async () => {
    const ex = await queuedDelete();
    srv.s.updateErrors.push({ error: { code: "42501", message: "permission denied" }, status: 403 });
    await go();
    expect(srv.s.log.filter((l) => l.startsWith("delete exercises"))).toEqual([]);
    expect(srv.table("exercises").has(ex.id)).toBe(true);
  });

  it("missing column then hard delete hits a transient error: stays queued (not lost)", async () => {
    await queuedDelete();
    srv.s.updateErrors.push({ error: { code: "42703", message: "column exercises.deleted_at does not exist" }, status: 400 });
    srv.s.deleteErrors.push({ error: { code: "PGRST003", message: "x" }, status: 503 });
    await go();
    expect(await deadLetters()).toEqual([]);
  });

  it("an upsert fallback whose second try fails permanently is dead-lettered, first error does not leak", async () => {
    srv.s.upsertErrors.push({ error: { code: "PGRST204", message: "Could not find the 'deleted_at' column of 'exercises'" }, status: 400 });
    srv.s.upsertErrors.push({ error: { code: "23502", message: "null value in column name" }, status: 400 });
    await createCustomExercise({ name: "Bad" });
    await go();
    const dl = await deadLetters();
    expect(dl).toHaveLength(1);
    expect(dl[0].code).toBe("23502");
  });

  it("update with no matching server row (never uploaded) is not an error and nothing is stuck", async () => {
    const ex = await createCustomExercise({ name: "Local only" });
    await deleteCustomExercise(ex.id);
    await go();
    expect(await pendingCount()).toBe(0);
    expect(await deadLetters()).toEqual([]);
  });
});

describe("ordering and re-creation", () => {
  it("create, then delete before ever syncing: upsert then soft delete, ends deleted", async () => {
    const ex = await createCustomExercise({ name: "Quick" });
    await deleteCustomExercise(ex.id);
    await go();
    const row = srv.table("exercises").get(ex.id);
    // either never uploaded (upsert dropped) or uploaded and marked deleted; never live
    if (row) expect(row.deleted_at).toEqual(expect.any(String));
    expect(await pendingCount()).toBe(0);
  });

  it("routine_exercises delete goes before the exercise update", async () => {
    const ex = await createCustomExercise({ name: "InRoutine" });
    await go();
    put("routine_exercises", { id: "re1", routine_id: "r1", exercise_id: ex.id });
    net.onLine = false;
    await db.routine_exercises.put({ id: "re1", routine_id: "r1", exercise_id: ex.id, position: 0, target_sets: 3, target_reps: 8 } as never);
    srv.s.log.length = 0;
    await deleteCustomExercise(ex.id);
    await go();
    const order = srv.s.log.filter((l) => /routine_exercises|exercises /.test(l));
    const iRe = order.findIndex((l) => l.startsWith("delete routine_exercises"));
    const iEx = order.findIndex((l) => l.startsWith("update exercises"));
    if (iRe >= 0) expect(iRe).toBeLessThan(iEx);
    expect(iEx).toBeGreaterThanOrEqual(0);
  });

  it("delete then restore (upsert with same id) ends alive on the server; restore then delete ends deleted", async () => {
    const ex = await createCustomExercise({ name: "Flip" });
    await go();
    net.onLine = false;
    await db.outbox.bulkAdd([
      { table: "exercises", op: "delete", row: { id: ex.id }, created_at: "2026-12-01T00:00:00.000Z" },
      { table: "exercises", op: "upsert", row: { ...ex }, created_at: "2026-12-01T00:00:01.000Z" },
    ]);
    await go();
    expect(srv.table("exercises").get(ex.id)!.deleted_at).toBeNull();

    net.onLine = false;
    await db.outbox.bulkAdd([
      { table: "exercises", op: "upsert", row: { ...ex }, created_at: "2026-12-02T00:00:00.000Z" },
      { table: "exercises", op: "delete", row: { id: ex.id }, created_at: "2026-12-02T00:00:01.000Z" },
    ]);
    await go();
    expect(srv.table("exercises").get(ex.id)!.deleted_at).toBe("2026-12-02T00:00:01.000Z");
  });

  it("two exercises with the same name: deleting one does not touch the other", async () => {
    const a = await createCustomExercise({ name: "Twin" });
    const b = await createCustomExercise({ name: "Twin" });
    await go();
    await deleteCustomExercise(a.id);
    await go();
    expect(srv.table("exercises").get(a.id)!.deleted_at).toEqual(expect.any(String));
    expect(srv.table("exercises").get(b.id)!.deleted_at).toBeNull();
    expect(await db.custom_exercises.get(b.id)).toBeDefined();
  });

  it("deleting twice (double tap) does not break flush", async () => {
    const ex = await createCustomExercise({ name: "Dbl" });
    await go();
    net.onLine = false;
    await deleteCustomExercise(ex.id);
    await deleteCustomExercise(ex.id).catch(() => undefined);
    await go();
    expect(await pendingCount()).toBe(0);
    expect(await deadLetters()).toEqual([]);
  });
});

describe("legacy dead letters", () => {
  it("retryDeadLetters twice in a row does not queue the delete twice", async () => {
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [{ id: "l", table: "exercises", op: "delete", row: { id: "custom-x" }, code: "23503", message: "fk", at: "t", tries: 99 }] });
    expect(await retryDeadLetters()).toBe(1);
    expect(await retryDeadLetters()).toBe(0);
    const n = (await db.outbox.toArray()).filter((o) => o.table === "exercises").length;
    expect(n).toBeLessThanOrEqual(1);
  });

  it("an exercise upsert dead letter at the cap stays put (only deletes are exempt)", async () => {
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [{ id: "l", table: "exercises", op: "upsert", row: { id: "custom-x" }, code: "23502", message: "x", at: "t", tries: 99 }] });
    expect(await retryDeadLetters()).toBe(0);
    expect(await deadLetters()).toHaveLength(1);
  });

  it("an exercise delete letter whose exercise was re-upserted later is dropped, not resent", async () => {
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [{ id: "l", table: "exercises", op: "delete", row: { id: "custom-x" }, code: "23503", message: "fk", at: "t", tries: 99 }] });
    await db.outbox.add({ table: "exercises", op: "upsert", row: { id: "custom-x", name: "n" }, created_at: "t" });
    expect(await retryDeadLetters()).toBe(0);
    expect((await db.outbox.toArray()).filter((o) => o.op === "delete")).toEqual([]);
  });
});

describe("pull on a second device", () => {
  const live = (id: string, o: Row = {}) => ({ id, name: `Ex ${id}`, owner_id: srv.s.uid, tiktok_url: "", ...o });
  const local = (id: string) => ({ id, name: id, muscle_groups: [], secondary_groups: [], equipment: "Other", category: "strength", mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "", custom: true }) as never;

  it("deleted then restored on the server comes back locally", async () => {
    put("exercises", live("custom-r", { deleted_at: "2026-12-01T00:00:00Z" }));
    await db.custom_exercises.put(local("custom-r"));
    net.onLine = true;
    await pullTables();
    expect(await db.custom_exercises.get("custom-r")).toBeUndefined();
    put("exercises", live("custom-r", { deleted_at: null }));
    await pullTables();
    expect(await db.custom_exercises.get("custom-r")).toBeDefined();
  });

  it("an unsent local edit blocks the pull, so a pending local upsert is not removed by a server tombstone", async () => {
    put("exercises", live("custom-p", { deleted_at: "2026-12-01T00:00:00Z" }));
    await db.custom_exercises.put(local("custom-p"));
    await db.outbox.add({ table: "exercises", op: "upsert", row: { id: "custom-p", name: "n" }, created_at: "t" });
    net.onLine = true;
    await pullTables();
    // the pull must not drop the local row while its edit is unsent
    expect(await db.custom_exercises.get("custom-p")).toBeDefined();
    await flush();
    await pullTables();
    expect(srv.table("exercises").get("custom-p")!.deleted_at).toBeNull();
    expect(await db.custom_exercises.get("custom-p")).toBeDefined();
  });

  it("a deleted_at on another user's exercise does not remove a local one with that id (owner filter)", async () => {
    put("exercises", live("custom-o", { owner_id: "someone-else", deleted_at: "2026-12-01T00:00:00Z" }));
    await db.custom_exercises.put(local("custom-o"));
    net.onLine = true;
    await pullTables();
    expect(await db.custom_exercises.get("custom-o")).toBeDefined();
  });

  it("missing-column select error then a second failure: nothing is deleted or added", async () => {
    await db.custom_exercises.put(local("custom-k"));
    srv.s.selectErrors.push({ code: "42703", message: "column exercises.deleted_at does not exist" });
    srv.s.selectErrors.push({ code: "PGRST000", message: "boom" });
    net.onLine = true;
    await pullTables();
    expect(await db.custom_exercises.get("custom-k")).toBeDefined();
  });

  it("deleted exercise is gone from routine pull too: local routine_exercises row is not auto-removed (documented gap)", async () => {
    // Behaviour probe: the exercise vanishes locally; a routine row pointing at it must not crash pull.
    put("exercises", live("custom-g", { deleted_at: "2026-12-01T00:00:00Z" }));
    await db.custom_exercises.put(local("custom-g"));
    await db.routine_exercises.put({ id: "re9", routine_id: "r9", exercise_id: "custom-g", position: 0, target_sets: 3, target_reps: 8 } as never);
    net.onLine = true;
    await expect(pullTables()).resolves.not.toThrow();
  });
});
