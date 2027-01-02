import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// QA: data loss, resurrection and retry cases for removing sets and the pull that mirrors it. Fake server only.

type Row = Record<string, unknown>;

const server = vi.hoisted(() => {
  const state = {
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    down: false,
    duringPull: null as null | (() => Promise<void>),
    pulls: 0,
  };
  const table = (n: string) => {
    if (!state.tables.has(n)) state.tables.set(n, new Map());
    return state.tables.get(n)!;
  };
  const rows = (n: string, c: string, v: unknown) => [...table(n).values()].filter((r) => r[c] === v);
  const query = (name: string): Record<string, unknown> => {
    const q: Record<string, unknown> = {};
    for (const m of ["eq", "gt", "in", "limit", "order", "gte"]) q[m] = () => q;
    q.then = async (ok: (v: unknown) => unknown) => {
      if (name !== "workouts") return ok({ data: [], error: null });
      state.pulls++;
      const data = [...table("workouts").values()].map((w) => ({
        ...w,
        workout_exercises: rows("workout_exercises", "workout_id", w.id).map((we) => ({ ...we, sets: rows("sets", "workout_exercise_id", we.id).map((s) => ({ ...s })) })),
      }));
      const hook = state.duringPull;
      state.duringPull = null;
      await hook?.();
      return ok({ data, error: null });
    };
    return q;
  };
  const write = (apply: () => void) => {
    if (state.down) return { error: { code: "", message: "network" } };
    apply();
    return { error: null };
  };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1" } } } }) },
    from: (n: string) => ({
      select: () => query(n),
      upsert: async (row: Record<string, unknown>) => write(() => table(n).set(row.id as string, { ...row })),
      delete: () => ({ eq: async (_c: string, id: string) => write(() => table(n).delete(id)) }),
    }),
  };
  return { state, table, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));
vi.stubGlobal("navigator", { onLine: true });
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../offline/db");
const { flush, pendingCount, pull } = await import("../offline/sync");
const { addPastSet, removePastSets } = await import("../pastWorkout");

afterAll(() => vi.unstubAllGlobals());

const ids = async () => ((await db.sets.toCollection().primaryKeys()) as string[]).sort();
const serverIds = () => [...server.table("sets").keys()].sort();
const allSent = () =>
  vi.waitFor(async () => {
    await flush();
    expect(await pendingCount()).toBe(0);
  });

beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  server.state.tables.clear();
  server.state.down = false;
  server.state.duringPull = null;
  await Promise.all(db.tables.map((t) => t.clear()));
  const at = new Date(Date.now() - 2 * 864e5).toISOString();
  const data: [string, Row[]][] = [
    ["workouts", [{ id: "w1", started_at: at, ended_at: at, notes: null, routine_id: null }]],
    ["workout_exercises", [{ id: "we1", workout_id: "w1", exercise_id: "bench", position: 0 }]],
    ["sets", ["s1", "s2", "s3"].map((id, i) => ({ id, workout_exercise_id: "we1", set_no: i + 1, reps: 8, weight: 60, is_warmup: false, rir: null, completed_at: at }))],
  ];
  for (const [t, list] of data) {
    await db.table(t).bulkPut(list);
    for (const r of list) server.table(t).set(r.id as string, { ...r });
  }
  server.state.pulls = 0;
});

describe("QA: removing sets", () => {
  it("a removal the network refused is not undone by a pull, and reaches the server later", async () => {
    server.state.down = true;
    await removePastSets(["s2"]);
    await pull();
    expect(await ids()).toEqual(["s1", "s3"]);
    server.state.down = false;
    await allSent();
    await pull();
    expect(await ids()).toEqual(["s1", "s3"]);
    expect(serverIds()).toEqual(["s1", "s3"]);
  });

  it("the same set tapped twice, then all the rest at once: one delete each, one set left", async () => {
    await Promise.all([removePastSets(["s1"]), removePastSets(["s1"])]);
    await Promise.all([removePastSets(["s2"]), removePastSets(["s3"])]);
    expect(await ids()).toHaveLength(1);
    await allSent();
    expect(serverIds()).toEqual(await ids());
    expect(await db.workout_exercises.count()).toBe(1);
  });

  it("asks again only while uploads keep landing, then applies", async () => {
    let left = 5;
    const again = async () => {
      await addPastSet("we1");
      await allSent();
      if (--left > 0) server.state.duringPull = again;
    };
    server.state.duringPull = again;
    await pull();
    expect(server.state.pulls).toBe(6);
    expect(await db.sets.count()).toBe(8);
  });

  it("a second tab uploading during this tab's pull does not lose the new set here", async () => {
    let added = "";
    server.state.duringPull = async () => {
      // A second copy of the modules is a second tab: same database, its own upload counter.
      vi.resetModules();
      const other = await import("../pastWorkout");
      const otherSync = await import("../offline/sync");
      added = (await other.addPastSet("we1"))!;
      await vi.waitFor(async () => {
        await otherSync.flush();
        expect(await otherSync.pendingCount()).toBe(0);
      });
    };
    await pull();
    expect(serverIds()).toContain(added);
    expect(await ids()).toContain(added);
  });
});
