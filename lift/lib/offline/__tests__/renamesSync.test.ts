import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise renames sync: upload, resets, the later change wins on pull, a
// server without migration 0006 never blocks the rest of sync, and account
// switches. In-memory fake Supabase only (the real trigger and RLS are
// covered by tests/integration/renames.itest.ts).

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Tables the server does not have (migration not applied). */
    missing: new Set<string>(),
    /** Every write fails with this network-style error (no code). */
    down: false,
    /** Writes to these tables fail with this retryable error. */
    failing: new Map<string, { code: string; message: string; status: number }>(),
    calls: [] as string[],
  };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (name === "exercise_renames" ? `${row.user_id}|${row.exercise_id}` : String(row.id));
  const missing = (name: string) => ({ error: { code: "PGRST205", message: `Could not find the table 'public.${name}'` }, status: 404 });
  const query = (name: string): Record<string, unknown> => ({
    eq: () => query(name),
    gte: () => query(name),
    order: () => query(name),
    then: async (ok: (v: unknown) => unknown) => {
      if (state.missing.has(name)) return ok({ data: null, ...missing(name) });
      const data = [...table(name).values()].map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : { ...r }));
      return ok({ data, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: () => query(name),
      upsert: async (row: Record<string, unknown>) => {
        state.calls.push(`upsert ${name}`);
        if (state.down) return { error: { code: "", message: "Failed to fetch" }, status: 0 };
        if (state.missing.has(name)) return missing(name);
        const fail = state.failing.get(name);
        if (fail) return { error: { code: fail.code, message: fail.message }, status: fail.status };
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        // Mirrors the 0006 trigger: only a newer change replaces the stored row (a tie keeps it).
        if (name === "exercise_renames" && cur && Date.parse(row.updated_at as string) <= Date.parse(cur.updated_at as string)) return { error: null, status: 201 };
        table(name).set(k, { ...row });
        return { error: null, status: 201 };
      },
      delete: () => ({ eq: async () => ({ error: null, status: 204 }) }),
    }),
  };
  return { state, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));

const net = { onLine: true };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { deadLetterKey, deadLetters, dismissDeadLetters, dismissedCount, enqueue, flush, pendingCount, pull, pullTables } = await import("../sync");
const owner = await import("../owner");
const { renameExercise } = await import("../../renames");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const OTHER = "22222222-2222-4222-8222-222222222222";
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverRename = (exercise_id: string) => server.table("exercise_renames").get(`${UID}|${exercise_id}`);
const putServerRename = (exercise_id: string, name: string | null, updated_at: string) =>
  server.table("exercise_renames").set(`${UID}|${exercise_id}`, { user_id: UID, exercise_id, name, updated_at });
const w = (id: string) => ({ id, started_at: new Date(Date.now() - 86400_000).toISOString(), ended_at: null, notes: null, routine_id: null });

beforeEach(async () => {
  await settle();
  server.state.tables.clear();
  server.state.missing.clear();
  server.state.failing.clear();
  server.state.calls = [];
  net.onLine = true;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
});

describe("upload", () => {
  it("sends a rename with the user's id and the change time", async () => {
    await renameExercise("squat", "Back Squat");
    await settle();
    const local = (await db.exercise_renames.get("squat"))!;
    expect(serverRename("squat")).toEqual({ user_id: UID, exercise_id: "squat", name: "Back Squat", updated_at: local.updated_at });
    expect(await pendingCount()).toBe(0);
  });

  it("sends a reset as a row with no name, never a delete", async () => {
    await renameExercise("squat", "Back Squat");
    await renameExercise("squat", null);
    await settle();
    expect(serverRename("squat")?.name).toBeNull();
    expect(server.state.calls.every((c) => c.startsWith("upsert"))).toBe(true);
  });

  it("a rename queued offline is sent when the device is back online", async () => {
    net.onLine = false;
    await renameExercise("custom-abc", "My Fly");
    await settle();
    expect(serverRename("custom-abc")).toBeUndefined();
    expect(await pendingCount()).toBe(1);
    net.onLine = true;
    await settle();
    expect(serverRename("custom-abc")?.name).toBe("My Fly");
  });
});

describe("a server without migration 0006", () => {
  it("keeps renames queued, sends everything else, and dead-letters nothing", async () => {
    server.state.missing.add("exercise_renames");
    await renameExercise("squat", "Back Squat");
    await enqueue([{ table: "workouts", op: "upsert", row: w("w1") }]);
    await settle();
    expect(server.table("workouts").has("w1")).toBe(true);
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["exercise_renames"]);
    expect(await deadLetters()).toEqual([]);
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Back Squat");
  });

  it("still pulls other devices' changes while renames wait", async () => {
    server.state.missing.add("exercise_renames");
    await renameExercise("squat", "Back Squat");
    server.table("workouts").set("w2", w("w2"));
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pull();
    expect(await db.workouts.get("w2")).toBeTruthy();
    expect(await db.measurements.get("m1")).toBeTruthy();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Back Squat");
  });

  it("uploads the waiting renames, in order, once the migration is applied", async () => {
    server.state.missing.add("exercise_renames");
    await renameExercise("squat", "Back Squat");
    await renameExercise("squat", "Low Bar Squat");
    await settle();
    expect(await pendingCount()).toBe(2);
    server.state.missing.clear();
    await settle();
    expect(serverRename("squat")?.name).toBe("Low Bar Squat");
    expect(await pendingCount()).toBe(0);
  });

  it("a network failure still holds the whole queue (nothing can be sent)", async () => {
    server.state.down = true;
    try {
      await renameExercise("squat", "Back Squat");
      await enqueue([{ table: "workouts", op: "upsert", row: w("w3") }]);
      await settle();
      expect(server.table("workouts").has("w3")).toBe(false);
      expect(await pendingCount()).toBe(2);
    } finally {
      server.state.down = false;
    }
  });
});

describe("any retryable rename error", () => {
  for (const [what, err] of [
    ["no code (network-style)", { code: "", message: "fetch failed", status: 0 }],
    ["a coded error such as row-level security", { code: "42501", message: "rls", status: 403 }],
    ["a server error", { code: "", message: "bad gateway", status: 502 }],
  ] as const) {
    it(`${what}: keeps renames queued in order and still sends the rest`, async () => {
      server.state.failing.set("exercise_renames", { ...err });
      await renameExercise("squat", "First");
      await renameExercise("squat", "Second");
      await enqueue([{ table: "workouts", op: "upsert", row: w("w4") }]);
      await settle();
      expect(server.table("workouts").has("w4")).toBe(true);
      expect((await db.outbox.orderBy("seq").toArray()).map((o) => o.row.name)).toEqual(["First", "Second"]);
      expect(await deadLetters()).toEqual([]);
      server.state.failing.clear();
      await settle();
      expect(serverRename("squat")?.name).toBe("Second");
      expect(await pendingCount()).toBe(0);
    });
  }

  it("a permanent rejection dead-letters only the rename and the rest is sent", async () => {
    server.state.failing.set("exercise_renames", { code: "23514", message: "check", status: 400 });
    await renameExercise("squat", "Bad");
    await enqueue([{ table: "workouts", op: "upsert", row: w("w5") }]);
    await settle();
    expect(server.table("workouts").has("w5")).toBe(true);
    expect((await deadLetters()).map((d) => d.table)).toEqual(["exercise_renames"]);
  });
});

describe("dead-lettered renames", () => {
  it("a later rename of the same exercise drops the old letter", async () => {
    server.state.failing.set("exercise_renames", { code: "23514", message: "check", status: 400 });
    await renameExercise("squat", "Bad");
    await settle();
    expect(await deadLetters()).toHaveLength(1);
    server.state.failing.clear();
    await renameExercise("squat", "Good");
    await settle();
    expect(await deadLetters()).toEqual([]);
    expect(serverRename("squat")?.name).toBe("Good");
  });

  it("dismissing one does not keep the device from another account for good", async () => {
    server.state.failing.set("exercise_renames", { code: "23514", message: "check", status: 400 });
    await renameExercise("squat", "Bad");
    await settle();
    expect(await dismissDeadLetters()).toBe(1);
    expect(await dismissedCount()).toBe(0);
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    expect(await owner.claimOwner(UID)).toBe(true);
  });

  it("the Profile > Sync key names the exercise", () => {
    expect(deadLetterKey({ table: "exercise_renames", op: "upsert", row: { exercise_id: "squat" }, at: "t" })).toBe("exercise_renames|upsert|squat|t");
  });
});

describe("after the upgrade from the old meta key", () => {
  // The upgrade left the copied rename at the oldest time, queued (renamesUpgrade.test.ts).
  const upgraded = async (exercise_id: string, name: string) => {
    const row = { exercise_id, name, updated_at: "1970-01-01T00:00:00.000Z" };
    await db.exercise_renames.put(row);
    await db.outbox.add({ table: "exercise_renames", op: "upsert", row: { ...row }, created_at: new Date().toISOString() });
  };

  it("a newer reset made on another device survives, here and on the server", async () => {
    await upgraded("squat", "Old local name");
    putServerRename("squat", null, "2026-06-01T10:00:00+00:00");
    await pull();
    expect(serverRename("squat")?.name).toBeNull();
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
    expect(await pendingCount()).toBe(0);
  });

  it("uploads it when the server has nothing for that exercise", async () => {
    await upgraded("bench", "My Bench");
    await pull();
    expect(serverRename("bench")?.name).toBe("My Bench");
    expect((await db.exercise_renames.get("bench"))?.name).toBe("My Bench");
  });

  it("two devices with copied renames converge on the one the server kept (a tie)", async () => {
    putServerRename("squat", "Phone name", "1970-01-01T00:00:00+00:00");
    await upgraded("squat", "Laptop name");
    await pull();
    expect(serverRename("squat")?.name).toBe("Phone name");
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Phone name");
  });
});

describe("pull", () => {
  it("brings another device's renames and resets to a new device", async () => {
    putServerRename("squat", "Back Squat", "2026-12-01T10:00:00+00:00");
    putServerRename("bench", null, "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect(await db.exercise_renames.get("squat")).toEqual({ exercise_id: "squat", name: "Back Squat", updated_at: "2026-12-01T10:00:00.000Z" });
    expect((await db.exercise_renames.get("bench"))?.name).toBeNull();
  });

  it("the later change wins: a newer server rename replaces an older local one", async () => {
    await db.exercise_renames.put({ exercise_id: "squat", name: "Old", updated_at: "2026-12-01T10:00:00.000Z" });
    putServerRename("squat", "New", "2026-12-02T10:00:00+00:00");
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("New");
  });

  it("a reset on another device propagates", async () => {
    await db.exercise_renames.put({ exercise_id: "squat", name: "Back Squat", updated_at: "2026-12-01T10:00:00.000Z" });
    putServerRename("squat", null, "2026-12-02T10:00:00+00:00");
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
  });

  it("an older server rename never resurrects a newer local reset", async () => {
    await db.exercise_renames.put({ exercise_id: "squat", name: null, updated_at: "2026-12-03T10:00:00.000Z" });
    putServerRename("squat", "Back Squat", "2026-12-01T10:00:00+00:00");
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
  });

  it("a newer rename still waiting to upload is kept, and wins on the server too", async () => {
    server.state.missing.add("exercise_renames");
    await renameExercise("squat", "Mine");
    server.state.missing.clear();
    putServerRename("squat", "Older elsewhere", "2026-01-01T00:00:00+00:00");
    // The pull runs with the rename still queued (renames do not hold pulls back).
    await pullTables();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Mine");
    await settle();
    expect(serverRename("squat")?.name).toBe("Mine");
  });

  it("an older rename uploaded late does not overwrite a later one from another device", async () => {
    net.onLine = false;
    await db.exercise_renames.put({ exercise_id: "squat", name: "Offline", updated_at: "2026-12-01T10:00:00.000Z" });
    await enqueue([{ table: "exercise_renames", op: "upsert", row: { exercise_id: "squat", name: "Offline", updated_at: "2026-12-01T10:00:00.000Z" } }]);
    putServerRename("squat", "Later elsewhere", "2026-12-02T10:00:00+00:00");
    net.onLine = true;
    await pull();
    expect(serverRename("squat")?.name).toBe("Later elsewhere");
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Later elsewhere");
  });

  it("without the renames table the other tables still apply", async () => {
    server.state.missing.add("exercise_renames");
    await db.exercise_renames.put({ exercise_id: "squat", name: "Mine", updated_at: "2026-12-01T10:00:00.000Z" });
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pullTables();
    expect(await db.measurements.get("m1")).toBeTruthy();
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Mine");
  });

  it("pull still waits for other queued writes", async () => {
    net.onLine = false;
    await enqueue([{ table: "measurements", op: "upsert", row: { id: "m2", type: "waist", value: 70, date: "2026-12-01" } }]);
    putServerRename("squat", "Back Squat", "2026-12-01T10:00:00+00:00");
    net.onLine = true;
    await pullTables();
    expect(await db.exercise_renames.get("squat")).toBeUndefined();
  });
});

describe("account switch", () => {
  it("another account taking the device over clears the previous account's renames", async () => {
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await db.exercise_renames.bulkPut([
      { exercise_id: "squat", name: "Back Squat", updated_at: "2026-12-01T10:00:00.000Z" },
      { exercise_id: "bench", name: null, updated_at: "2026-12-01T10:00:00.000Z" },
    ]);
    await db.meta.put({ key: "renames", value: { squat: "Legacy" } });
    expect(await owner.claimOwner(UID)).toBe(true);
    expect(await db.exercise_renames.count()).toBe(0);
    expect(await db.meta.get("renames")).toBeUndefined();
  });

  it("a rename not yet uploaded keeps the device with its account", async () => {
    net.onLine = false;
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await renameExercise("squat", "Back Squat");
    expect(await owner.claimOwner(UID)).toBe(false);
    expect((await db.exercise_renames.get("squat"))?.name).toBe("Back Squat");
  });
});
