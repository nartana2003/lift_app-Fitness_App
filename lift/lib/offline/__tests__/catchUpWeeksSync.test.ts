import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Catch up weeks sync (catch_up_weeks, migration 0009): upload, the later
// change wins on pull, a server without 0009 never blocks the rest of sync,
// and account switches. In-memory fake Supabase only (the real trigger, checks
// and RLS are covered by tests/integration/catchUpWeeks.itest.ts).

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    tables: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Tables the server does not have (migration not applied). */
    missing: new Set<string>(),
    /** Writes to these tables fail with this error. */
    failing: new Map<string, { code: string; message: string; status: number }>(),
    calls: [] as string[],
    /** Reads, as "table|columns|ids filtered on" (ids only for an .in() filter). */
    selects: [] as string[],
    /** .in() reads of these tables fail. */
    failingIn: new Set<string>(),
  };
  const PER_KEY: Record<string, string> = { exercise_renames: "exercise_id", exercise_media: "exercise_id", catch_up_weeks: "week" };
  const table = (name: string) => {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name)!;
  };
  const keyOf = (name: string, row: Record<string, unknown>) => (PER_KEY[name] ? `${row.user_id}|${row[PER_KEY[name]]}` : String(row.id));
  const missing = (name: string) => ({ error: { code: "PGRST205", message: `Could not find the table 'public.${name}'` }, status: 404 });
  const query = (name: string, columns = "*", inFilter?: [string, string[]]): Record<string, unknown> => ({
    eq: () => query(name, columns, inFilter),
    gte: () => query(name, columns, inFilter),
    order: () => query(name, columns, inFilter),
    in: (col: string, vals: string[]) => query(name, columns, [col, vals]),
    then: async (ok: (v: unknown) => unknown) => {
      state.selects.push(`${name}|${columns}|${inFilter ? inFilter[1].join(",") : ""}`);
      if (state.missing.has(name)) return ok({ data: null, ...missing(name) });
      if (inFilter && state.failingIn.has(name)) return ok({ data: null, error: { code: "", message: "bad gateway" }, status: 502 });
      let rows = [...table(name).values()];
      if (inFilter) rows = rows.filter((r) => inFilter[1].includes(r[inFilter[0]] as string));
      // Only the asked columns come back, as from PostgREST (the joined workout children aside).
      const pick = (r: Record<string, unknown>) => (columns.includes("(") || columns === "*" ? { ...r } : Object.fromEntries(columns.split(",").map((c) => c.trim()).map((c) => [c, r[c]])));
      const data = rows.map((r) => (name === "workouts" ? { ...r, workout_exercises: [] } : pick(r)));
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
        const fail = state.failing.get(name);
        if (fail) return { error: { code: fail.code, message: fail.message }, status: fail.status };
        const k = keyOf(name, row);
        const cur = table(name).get(k);
        // Mirrors the 0006 / 0007 / 0009 triggers: only a newer change replaces the stored row (a tie keeps it).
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
const { deadLetters, enqueue, flush, pendingCount, pull, pullTables, PULLED_EVENT } = await import("../sync");
const owner = await import("../owner");
const { markDone, saveSwap } = await import("../../catchUpWeek");

afterAll(() => vi.unstubAllGlobals());

const UID = server.state.uid;
const OTHER = "22222222-2222-4222-8222-222222222222";
const WEEK = "2026-10-12";
const idle = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await flush();
    await idle();
  }
};
const serverWeek = (week = WEEK) => server.table("catch_up_weeks").get(`${UID}|${week}`);
const data = (swaps: Record<string, string>) => ({ plan: null, swaps, added: {}, done: [] });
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
  it("sends the week with the user's id and the change time, as an upsert", async () => {
    await saveSwap(WEEK, "2026-10-16", "curl", "hammer");
    await settle();
    const local = (await db.catch_up_weeks.get(WEEK))!;
    expect(serverWeek()).toEqual({ user_id: UID, week: WEEK, data: data({ "2026-10-16|curl": "hammer" }), updated_at: local.updated_at });
    expect(server.state.calls).toEqual(["upsert catch_up_weeks"]);
    expect(await pendingCount()).toBe(0);
  });

  it("a change made offline is kept here and sent once back online", async () => {
    net.onLine = false;
    await markDone(WEEK, ["a"]);
    await settle();
    expect(serverWeek()).toBeUndefined();
    net.onLine = true;
    await settle();
    expect(serverWeek()?.data).toEqual({ ...data({}), done: ["a"] });
  });
});

describe("a server without migration 0009", () => {
  it("keeps the week queued, sends everything else and dead-letters nothing", async () => {
    server.state.missing.add("catch_up_weeks");
    await saveSwap(WEEK, "2026-10-16", "curl", "hammer");
    await enqueue([{ table: "workouts", op: "upsert", row: w("w1") }]);
    await settle();
    expect(server.table("workouts").has("w1")).toBe(true);
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["catch_up_weeks"]);
    expect(await deadLetters()).toEqual([]);
    expect((await db.catch_up_weeks.get(WEEK))?.data.swaps).toEqual({ "2026-10-16|curl": "hammer" });
  });

  it("still pulls other devices' changes while the week waits, and the other tables apply", async () => {
    server.state.missing.add("catch_up_weeks");
    await saveSwap(WEEK, "2026-10-16", "curl", "hammer");
    server.table("workouts").set("w2", w("w2"));
    server.table("measurements").set("m1", { id: "m1", type: "body_weight", value: 80, date: "2026-12-01" });
    await pull();
    expect(await db.workouts.get("w2")).toBeTruthy();
    expect(await db.measurements.get("m1")).toBeTruthy();
    expect((await db.catch_up_weeks.get(WEEK))?.data.swaps).toEqual({ "2026-10-16|curl": "hammer" });
  });

  it("uploads the waiting week once the migration is applied", async () => {
    server.state.missing.add("catch_up_weeks");
    await saveSwap(WEEK, "2026-10-16", "curl", "hammer");
    await markDone(WEEK, ["a"]);
    await settle();
    expect(await pendingCount()).toBe(2);
    server.state.missing.clear();
    await settle();
    expect(serverWeek()?.data).toEqual({ ...data({ "2026-10-16|curl": "hammer" }), done: ["a"] });
    expect(await pendingCount()).toBe(0);
  });
});

describe("pull", () => {
  it("brings another device's week to this one, cleaned", async () => {
    server.table("catch_up_weeks").set(`${UID}|${WEEK}`, { user_id: UID, week: WEEK, data: { ...data({ "2026-10-16|curl": "hammer" }), junk: 1 }, updated_at: "2026-10-14T10:00:00+00:00" });
    await pullTables();
    expect(await db.catch_up_weeks.get(WEEK)).toEqual({ week: WEEK, data: data({ "2026-10-16|curl": "hammer" }), updated_at: "2026-10-14T10:00:00.000Z" });
  });

  it("the later change wins: an older server week never replaces a newer one here", async () => {
    await db.catch_up_weeks.put({ week: WEEK, data: data({ a: "new" }), updated_at: "2026-10-15T10:00:00.000Z" });
    server.table("catch_up_weeks").set(`${UID}|${WEEK}`, { user_id: UID, week: WEEK, data: data({ a: "old" }), updated_at: "2026-10-14T10:00:00.000Z" });
    await pullTables();
    expect((await db.catch_up_weeks.get(WEEK))?.data.swaps).toEqual({ a: "new" });
    server.table("catch_up_weeks").set(`${UID}|${WEEK}`, { user_id: UID, week: WEEK, data: data({ a: "newest" }), updated_at: "2026-10-16T10:00:00.000Z" });
    await pullTables();
    expect((await db.catch_up_weeks.get(WEEK))?.data.swaps).toEqual({ a: "newest" });
  });

  it("a newer week still waiting to upload is kept, and wins on the server too", async () => {
    server.table("catch_up_weeks").set(`${UID}|${WEEK}`, { user_id: UID, week: WEEK, data: data({ a: "server" }), updated_at: "2000-01-01T00:00:00.000Z" });
    server.state.missing.add("catch_up_weeks");
    await saveSwap(WEEK, "2026-10-16", "curl", "mine");
    server.state.missing.clear();
    // Pulled before the upload: the queued, newer week here stays.
    net.onLine = true;
    await pullTables();
    expect((await db.catch_up_weeks.get(WEEK))?.data.swaps).toEqual({ "2026-10-16|curl": "mine" });
    await settle();
    expect((serverWeek()?.data as { swaps: unknown } | undefined)?.swaps).toEqual({ "2026-10-16|curl": "mine" });
  });
});

describe("the pulled signal", () => {
  it("fires once a pull has applied the server's rows, and not while changes wait to upload", async () => {
    let fired = 0;
    const on = () => fired++;
    window.addEventListener(PULLED_EVENT, on);
    await pull();
    expect(fired).toBe(1);
    expect(await pullTables()).toBe(true);
    net.onLine = false;
    await enqueue([{ table: "workouts", op: "upsert", row: w("w9") }]);
    net.onLine = true;
    server.state.failing.set("workouts", { code: "", message: "offline", status: 0 });
    await pull();
    expect(fired).toBe(1);
    expect(await pullTables()).toBe(false);
    server.state.missing.delete("planned_days");
    window.removeEventListener(PULLED_EVENT, on);
  });

  it("fires no event when the planned days could not be loaded", async () => {
    let fired = 0;
    const on = () => fired++;
    window.addEventListener(PULLED_EVENT, on);
    // The fake server fails a select only for a missing table; any failed select reads the same here.
    server.state.missing.add("planned_days");
    await pull();
    expect(fired).toBe(0);
    expect(await pullTables()).toBe(false);
    server.state.missing.delete("planned_days");
    window.removeEventListener(PULLED_EVENT, on);
  });
});

describe("account switch", () => {
  it("another account taking the device over clears the previous account's weeks", async () => {
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await db.catch_up_weeks.put({ week: WEEK, data: data({ a: "b" }), updated_at: "2026-10-14T10:00:00.000Z" });
    expect(await owner.claimOwner(UID)).toBe(true);
    expect(await db.catch_up_weeks.count()).toBe(0);
  });

  it("a week not yet uploaded keeps the device with its account", async () => {
    net.onLine = false;
    await db.meta.put({ key: owner.OWNER_KEY, value: OTHER });
    await saveSwap(WEEK, "2026-10-16", "curl", "hammer");
    expect(await owner.claimOwner(UID)).toBe(false);
    expect(await db.catch_up_weeks.count()).toBe(1);
  });
});
