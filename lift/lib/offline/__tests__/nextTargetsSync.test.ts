import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Next workout targets sync (next_targets, migration 0012): Use, Undo and a
// logged workout upload, the later change wins on pull (a clear included), a
// server without 0012 never blocks the rest of sync, and account switches.
// In-memory fake Supabase only (the real trigger, check and RLS are covered by
// tests/integration/nextTargets.itest.ts).

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Tables the server does not have (migration not applied). */
    missing: new Set<string>(),
    calls: [] as string[],
  };
  const PER_KEY: Record<string, string> = { exercise_renames: "exercise_id", exercise_media: "exercise_id", catch_up_weeks: "week", next_targets: "exercise_id" };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (PER_KEY[name] ? `${row.user_id}|${row[PER_KEY[name]]}` : String(row.id));
  const missing = (name: string) => ({ error: { code: "PGRST205", message: `Could not find the table 'public.${name}'` }, status: 404 });
  const query = (name: string, columns = "*"): Record<string, unknown> => ({
    eq: () => query(name, columns),
    gte: () => query(name, columns),
    order: () => query(name, columns),
    in: () => query(name, columns),
    then: async (ok: (v: unknown) => unknown) => {
      if (state.missing.has(name)) return ok({ data: null, ...missing(name) });
      const pick = (r: Record<string, unknown>) => (columns.includes("(") || columns === "*" ? { ...r } : Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, r[c]])));
      const data = [...table(name).values()].map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : pick(r)));
      return ok({ data, error: null });
    },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (columns?: string) => query(name, columns),
      upsert: async (row: Record<string, unknown>) => {
        state.calls.push(`upsert ${name}`);
        if (state.missing.has(name)) return missing(name);
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        // Mirrors the per-key triggers (0006 / 0007 / 0009 / 0012): only a newer change replaces the stored row.
        if (PER_KEY[name] && cur && Date.parse(row.updated_at as string) <= Date.parse(cur.updated_at as string)) return { error: null, status: 201 };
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
const { deadLetters, enqueue, flush, pendingCount, pull, pullTables } = await import("../sync");
const owner = await import("../owner");
const { nextTargetFor, nextTargetMap, setNextTarget, undoNextTarget } = await import("../../nextTarget");
const { addExercises, finishWorkout, getActive, startWorkout, toggleSetDone, updateSet } = await import("../../workout");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const OTHER = "22222222-2222-4222-8222-222222222222";
const LIFT = "Barbell_Squat";
const T = { sets: 3, reps: 8, weight: 55, reason: "r" };
const NOW = new Date("2026-12-22T12:00:00.000Z");
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverRow = (id = LIFT) => server.table("next_targets").get(`${UID}|${id}`);
const putServer = (row: Record<string, unknown>) => server.table("next_targets").set(`${UID}|${row.exercise_id}`, { user_id: UID, ...row });
const w = (id: string) => ({ id, started_at: new Date(Date.now() - 86400_000).toISOString(), ended_at: null, notes: null, routine_id: null });

/** Logs one ticked set of the lift in a finished workout on this device. */
async function log(lift = LIFT) {
  await startWorkout();
  await addExercises([lift]);
  const ex = (await getActive())!.exercises[0];
  await updateSet(ex.id, ex.sets[0].id, { weight: 55, reps: 8 });
  await toggleSetDone(ex.id, ex.sets[0].id);
  return finishWorkout();
}

beforeEach(async () => {
  await settle();
  server.state.tables.clear();
  server.state.missing.clear();
  server.state.calls = [];
  net.onLine = true;
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: owner.OWNER_KEY, value: UID });
});

describe("upload", () => {
  it("Use sends the target with the user's id and the Use time, as an upsert", async () => {
    const t = await setNextTarget(LIFT, T, NOW);
    await settle();
    expect(serverRow()).toEqual({ user_id: UID, exercise_id: LIFT, target: t, updated_at: NOW.toISOString() });
    expect(server.state.calls).toEqual(["upsert next_targets"]);
    expect(await pendingCount()).toBe(0);
  });

  it("Undo sends the clear, so the other devices drop the target too", async () => {
    const t = await setNextTarget(LIFT, T, NOW);
    await settle();
    await undoNextTarget(LIFT, t.set_at);
    await settle();
    expect(serverRow()?.target).toBeNull();
    expect(Date.parse(serverRow()?.updated_at as string)).toBeGreaterThan(NOW.getTime());
  });

  it("a logged workout sends the clear of the lift it logged", async () => {
    await setNextTarget(LIFT, T, NOW);
    await setNextTarget("Deadlift", T, NOW);
    await settle();
    await log();
    await settle();
    expect(serverRow()?.target).toBeNull();
    expect(serverRow("Deadlift")?.target).toMatchObject(T);
    expect(await pendingCount()).toBe(0);
  });

  it("Use made offline is kept here and sent once back online", async () => {
    net.onLine = false;
    await setNextTarget(LIFT, T, NOW);
    await settle();
    expect(serverRow()).toBeUndefined();
    expect(nextTargetFor(await nextTargetMap(), LIFT, undefined)).toMatchObject(T);
    net.onLine = true;
    await settle();
    expect(serverRow()?.target).toMatchObject(T);
  });
});

describe("a server without migration 0012", () => {
  it("keeps the target queued, sends everything else and dead-letters nothing", async () => {
    server.state.missing.add("next_targets");
    await setNextTarget(LIFT, T, NOW);
    await enqueue([{ table: "workouts", op: "upsert", row: w("w1") }]);
    await settle();
    expect(server.table("workouts").has("w1")).toBe(true);
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["next_targets"]);
    expect(await deadLetters()).toEqual([]);
    expect(nextTargetFor(await nextTargetMap(), LIFT, undefined)).toMatchObject(T);
  });

  it("still pulls the other tables while the target waits", async () => {
    server.state.missing.add("next_targets");
    await setNextTarget(LIFT, T, NOW);
    server.table("workouts").set("w2", w("w2"));
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pull();
    expect(await db.workouts.get("w2")).toBeTruthy();
    expect(await db.measurements.get("m1")).toBeTruthy();
    expect(nextTargetFor(await nextTargetMap(), LIFT, undefined)).toMatchObject(T);
  });

  it("uploads the waiting changes once the migration is applied, the last one winning", async () => {
    server.state.missing.add("next_targets");
    const t = await setNextTarget(LIFT, T, NOW);
    await undoNextTarget(LIFT, t.set_at);
    await settle();
    expect(await pendingCount()).toBe(2);
    server.state.missing.clear();
    await settle();
    expect(serverRow()?.target).toBeNull();
    expect(await pendingCount()).toBe(0);
  });
});

describe("pull", () => {
  it("brings a target set on another device to this one, and the workout starts from it", async () => {
    putServer({ exercise_id: LIFT, target: { ...T, set_at: NOW.toISOString(), junk: 1 }, updated_at: "2026-12-22T12:00:00+00:00" });
    await pullTables();
    expect(await db.next_targets.get(LIFT)).toEqual({ exercise_id: LIFT, target: { ...T, set_at: NOW.toISOString() }, updated_at: NOW.toISOString() });
    await startWorkout({ exercises: [{ exercise_id: LIFT }] });
    expect((await getActive())!.exercises[0].sets.map((s) => [s.weight, s.reps])).toEqual([[55, 8], [55, 8], [55, 8]]);
  });

  it("a clear made on another device replaces an older target here", async () => {
    await db.next_targets.put({ exercise_id: LIFT, target: { ...T, set_at: NOW.toISOString() }, updated_at: NOW.toISOString() });
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T13:00:00.000Z" });
    await pullTables();
    expect(await nextTargetMap()).toEqual({});
  });

  it("the later change wins: an older server row never replaces a newer one here", async () => {
    const mine = { ...T, weight: 60, set_at: "2026-12-22T14:00:00.000Z" };
    await db.next_targets.put({ exercise_id: LIFT, target: mine, updated_at: mine.set_at });
    putServer({ exercise_id: LIFT, target: null, updated_at: "2026-12-22T13:00:00.000Z" });
    await pullTables();
    expect((await db.next_targets.get(LIFT))?.target).toEqual(mine);
  });

  it("a malformed server row is ignored and the target here is kept", async () => {
    const mine = { ...T, set_at: NOW.toISOString() };
    await db.next_targets.put({ exercise_id: LIFT, target: mine, updated_at: NOW.toISOString() });
    putServer({ exercise_id: LIFT, target: { ...T, sets: 0, set_at: NOW.toISOString() }, updated_at: "2027-01-01T00:00:00.000Z" });
    putServer({ exercise_id: "Bench", target: "x", updated_at: "2027-01-01T00:00:00.000Z" });
    await pullTables();
    expect((await db.next_targets.get(LIFT))?.target).toEqual(mine);
    expect(await db.next_targets.get("Bench")).toBeUndefined();
  });

  it("a pulled target is stale once a later session of the lift is here", async () => {
    putServer({ exercise_id: LIFT, target: { ...T, set_at: NOW.toISOString() }, updated_at: NOW.toISOString() });
    await pullTables();
    await db.workouts.put({ id: "w-later", started_at: "2026-12-23T09:00:00.000Z", ended_at: "2026-12-23T10:00:00.000Z", notes: null, routine_id: null });
    await db.workout_exercises.put({ id: "we-later", workout_id: "w-later", exercise_id: LIFT, position: 0 });
    await db.sets.put({ id: "s-later", workout_exercise_id: "we-later", set_no: 1, reps: 6, weight: 70, is_warmup: false, rir: null, completed_at: "2026-12-23T10:00:00.000Z" });
    await startWorkout({ exercises: [{ exercise_id: LIFT }] });
    expect((await getActive())!.exercises[0].sets.map((s) => [s.weight, s.reps])).toEqual([[70, 6]]);
  });

  it("a newer change still waiting to upload is kept, and wins on the server too", async () => {
    putServer({ exercise_id: LIFT, target: { ...T, weight: 40, set_at: "2000-01-01T00:00:00.000Z" }, updated_at: "2000-01-01T00:00:00.000Z" });
    server.state.missing.add("next_targets");
    const t = await setNextTarget(LIFT, T, NOW);
    server.state.missing.clear();
    await pullTables();
    expect((await db.next_targets.get(LIFT))?.target).toEqual(t);
    await settle();
    expect(serverRow()?.target).toEqual(t);
  });
});

describe("two devices", () => {
  it("Use on one device reaches the other; logging the lift there clears it on the first", async () => {
    // Device A: Use, uploaded.
    const t = await setNextTarget(LIFT, T, NOW);
    await settle();
    // Device B (a fresh store for the same account) pulls it.
    await Promise.all(db.tables.map((x) => x.clear()));
    await db.meta.put({ key: owner.OWNER_KEY, value: UID });
    await pullTables();
    expect(nextTargetFor(await nextTargetMap(), LIFT, undefined)).toEqual(t);
    // B logs the lift: the clear is uploaded.
    await log();
    await settle();
    expect(serverRow()?.target).toBeNull();
    // Back on A (its old copy of the target), the pull drops it.
    await db.next_targets.put({ exercise_id: LIFT, target: t, updated_at: t.set_at });
    await pullTables();
    expect(await nextTargetMap()).toEqual({});
  });
});

describe("account switch", () => {
  it("another account taking the device over clears the previous account's targets", async () => {
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await db.next_targets.put({ exercise_id: LIFT, target: { ...T, set_at: NOW.toISOString() }, updated_at: NOW.toISOString() });
    expect(await owner.claimOwner(UID)).toBe(true);
    expect(await db.next_targets.count()).toBe(0);
  });

  it("a target not yet uploaded keeps the device with its account", async () => {
    net.onLine = false;
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await setNextTarget(LIFT, T, NOW);
    expect(await owner.claimOwner(UID)).toBe(false);
    expect(await db.next_targets.count()).toBe(1);
  });
});
