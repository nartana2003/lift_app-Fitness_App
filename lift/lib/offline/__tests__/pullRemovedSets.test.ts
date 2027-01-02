import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// A set or exercise removed on another device goes here too on the next pull, and
// nothing that exists only on this device is ever lost. In-memory fake Supabase only.

type Row = Record<string, unknown>;

const server = vi.hoisted(() => {
  const state = {
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Error for writes of these row ids. */
    errors: new Map<string, { code: string; message: string }>(),
    /** Runs once, after the server read the workouts and before the response arrives. */
    duringPull: null as null | (() => Promise<void>),
    pulls: 0,
  };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const rows = (name: string, col: string, v: unknown) => [...table(name).values()].filter((r) => r[col] === v);
  const pulled = (since: string) =>
    [...table("workouts").values()]
      .filter((w) => (w.started_at as string) >= since)
      .map((w) => ({
        ...w,
        workout_exercises: rows("workout_exercises", "workout_id", w.id).map((we) => ({
          ...we,
          sets: rows("sets", "workout_exercise_id", we.id).map((s) => ({ ...s })),
        })),
      }));
  const query = (name: string, since = ""): Record<string, unknown> => ({
    eq: () => query(name, since),
    gt: () => query(name, since),
    in: () => query(name, since),
    limit: () => query(name, since),
    order: () => query(name, since),
    gte: (_c: string, v: string) => query(name, v),
    then: async (ok: (v: unknown) => unknown) => {
      if (name !== "workouts") return ok({ data: [], error: null });
      state.pulls++;
      const data = pulled(since);
      const hook = state.duringPull;
      state.duringPull = null;
      await hook?.();
      return ok({ data, error: null });
    },
  });
  const write = (id: string, apply: () => void) => {
    const error = state.errors.get(id) ?? null;
    if (!error) apply();
    return { error };
  };
  const remove = (name: string, id: string) => {
    table(name).delete(id);
    // Foreign keys cascade, as in the schema.
    if (name === "workouts") for (const we of rows("workout_exercises", "workout_id", id)) remove("workout_exercises", we.id as string);
    if (name === "workout_exercises") for (const s of rows("sets", "workout_exercise_id", id)) remove("sets", s.id as string);
  };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1" } } } }) },
    from: (name: string) => ({
      select: () => query(name),
      upsert: async (row: Record<string, unknown>) => write(row.id as string, () => table(name).set(row.id as string, { ...row })),
      delete: () => ({ eq: async (_c: string, id: string) => write(id, () => remove(name, id)) }),
    }),
  };
  return { state, table, remove, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));
vi.stubGlobal("navigator", { onLine: true });
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { DEAD_LETTER_KEY, deleteWorkout, dismissDeadLetters, flush, MAX_DEAD_LETTERS, pendingCount, pull } = await import("../sync");
const { addPastExercises, addPastSet, removePastSets } = await import("../../pastWorkout");

afterAll(() => vi.unstubAllGlobals());

const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
const idle = () => new Promise((r) => setTimeout(r, 0));
const setIds = async () => ((await db.sets.toCollection().primaryKeys()) as string[]).sort();
const weIds = async () => ((await db.workout_exercises.toCollection().primaryKeys()) as string[]).sort();

/** The same workout here and on the server: we1 with s1 and s2, we2 with s3. */
async function seed(id = "w1", p = "", days = 2) {
  const at = daysAgo(days);
  const s = (sid: string, we: string, set_no: number) => ({ id: p + sid, workout_exercise_id: p + we, set_no, reps: 8, weight: 60, is_warmup: false, rir: null, completed_at: at });
  const data: [string, Row[]][] = [
    ["workouts", [{ id, started_at: at, ended_at: at, notes: null, routine_id: null }]],
    ["workout_exercises", [{ id: `${p}we1`, workout_id: id, exercise_id: "bench", position: 0 }, { id: `${p}we2`, workout_id: id, exercise_id: "row", position: 1 }]],
    ["sets", [s("s1", "we1", 1), s("s2", "we1", 2), s("s3", "we2", 1)]],
  ];
  for (const [t, list] of data) {
    await db.table(t).bulkPut(list);
    for (const r of list) server.table(t).set(r.id as string, { ...r });
  }
}

/** Waits until everything queued here has reached the server. */
const allSent = () =>
  vi.waitFor(async () => {
    await flush();
    expect(await pendingCount()).toBe(0);
  });

beforeEach(async () => {
  await idle();
  server.state.tables.clear();
  server.state.errors.clear();
  server.state.duringPull = null;
  await Promise.all(db.tables.map((t) => t.clear()));
  await seed();
  server.state.pulls = 0;
});

describe("pull: sets and exercises removed on another device", () => {
  it("removes a set the server no longer has and keeps the rest", async () => {
    server.remove("sets", "s2");
    await pull();
    expect(await setIds()).toEqual(["s1", "s3"]);
    expect(await weIds()).toEqual(["we1", "we2"]);
  });

  it("removes an exercise the server no longer has, with its sets", async () => {
    server.remove("workout_exercises", "we2");
    await pull();
    expect(await weIds()).toEqual(["we1"]);
    expect(await setIds()).toEqual(["s1", "s2"]);
  });

  it("leaves a workout outside the pulled window alone", async () => {
    await seed("old", "old-", 500);
    server.remove("sets", "old-s2");
    await pull();
    expect(await setIds()).toContain("old-s2");
  });

  it("changes nothing while a local write is still queued", async () => {
    server.remove("sets", "s2");
    server.state.errors.set("s1", { code: "", message: "offline" });
    await db.outbox.add({ table: "sets", op: "upsert", row: { id: "s1" }, created_at: "t" });
    await pull();
    expect(await setIds()).toEqual(["s1", "s2", "s3"]);
  });
});

describe("pull: rows the server rejected are the only copy", () => {
  it.each(["a set", "an exercise"])("keeps every row of a workout with %s rejected, also after Dismiss", async (what) => {
    const reject = { code: "23503", message: "fk" };
    if (what === "a set") {
      await db.sets.put({ ...(await db.sets.get("s1"))!, id: "mine" });
      server.state.errors.set("mine", reject);
      await db.outbox.add({ table: "sets", op: "upsert", row: { ...(await db.sets.get("mine"))! }, created_at: "t" });
    } else {
      await db.workout_exercises.put({ id: "myWe", workout_id: "w1", exercise_id: "custom", position: 2 });
      await db.sets.put({ ...(await db.sets.get("s1"))!, id: "mine", workout_exercise_id: "myWe" });
      server.state.errors.set("myWe", reject);
      await db.outbox.add({ table: "workout_exercises", op: "upsert", row: { ...(await db.workout_exercises.get("myWe"))! }, created_at: "t" });
    }
    await allSent();
    await pull();
    expect(await setIds()).toEqual(["mine", "s1", "s2", "s3"]);
    expect(await dismissDeadLetters()).toBe(1);
    await pull();
    expect(await setIds()).toEqual(["mine", "s1", "s2", "s3"]);
  });
});

describe("pull: more rejected rows than the list holds", () => {
  it("still keeps a workout whose letter was pushed out of the list", async () => {
    const other = { table: "measurements", op: "upsert", code: "23503", message: "", at: "t" };
    const letters = Array.from({ length: MAX_DEAD_LETTERS }, (_, i) => ({ ...other, id: `l${i}`, row: { id: `m${i}` } }));
    await db.sets.put({ ...(await db.sets.get("s1"))!, id: "mine" });
    letters[0] = { ...other, table: "sets", id: "l0", row: { ...(await db.sets.get("mine"))! } as never };
    await db.meta.put({ key: DEAD_LETTER_KEY, value: letters });
    server.state.errors.set("last", { code: "23503", message: "fk" });
    await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "last" }, created_at: "t" });
    await allSent();
    expect(((await db.meta.get(DEAD_LETTER_KEY))!.value as { id: string }[]).some((l) => l.id === "l0")).toBe(false);
    await pull();
    expect(await setIds()).toContain("mine");
  });
});

describe("pull: writes sent while the request is in flight", () => {
  it("keeps a set and an exercise uploaded meanwhile", async () => {
    let added: string[] = [];
    server.state.duringPull = async () => {
      added = [(await addPastSet("we1"))!, ...(await addPastExercises("w1", ["curl"]))];
      await allSent();
    };
    await pull();
    expect(await setIds()).toEqual(["s1", "s2", "s3", ...added].sort());
    expect(await db.workout_exercises.count()).toBe(3);
    // The first response was out of date, so it asked again.
    expect(server.state.pulls).toBe(2);
  });

  it("does not bring back a set, an exercise or a workout deleted meanwhile", async () => {
    await seed("w2", "b-");
    server.state.duringPull = async () => {
      await removePastSets(["s2", "s3"]);
      await deleteWorkout("w2");
      await allSent();
    };
    await pull();
    expect(await setIds()).toEqual(["s1"]);
    expect(await weIds()).toEqual(["we1"]);
    expect(await db.workouts.toCollection().primaryKeys()).toEqual(["w1"]);
  });
});
