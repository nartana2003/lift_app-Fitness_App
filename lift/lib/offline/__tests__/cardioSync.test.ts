import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Cardio time and distance on sets (migration 0008): upload, pull, and a server
// without the new columns. In-memory fake Supabase only.

const server = vi.hoisted(() => {
  const state = {
    uid: "11111111-1111-4111-8111-111111111111",
    /** False: the server has no duration_sec / distance_km columns (0008 not applied). */
    migrated: true,
    selects: [] as string[],
    upserts: [] as { table: string; row: Record<string, unknown> }[],
    workouts: [] as Record<string, unknown>[],
  };
  const pulled = (cols: string) => {
    const run = async () => {
      state.selects.push(cols);
      if (!state.migrated && cols.includes("duration_sec")) return { data: null, error: { code: "42703", message: "column sets_1.duration_sec does not exist" } };
      const withCardio = cols.includes("duration_sec");
      const data = state.workouts.map((w) => ({
        ...w,
        workout_exercises: (w.workout_exercises as Record<string, unknown>[]).map((we) => ({
          ...we,
          sets: (we.sets as Record<string, unknown>[]).map((s) => {
            if (withCardio) return { duration_sec: null, distance_km: null, ...s };
            const { duration_sec: _d, distance_km: _k, ...rest } = s;
            void _d;
            void _k;
            return rest;
          }),
        })),
      }));
      return { data, error: null };
    };
    const q: Record<string, unknown> = {
      gte: () => q,
      order: () => q,
      eq: () => q,
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad),
    };
    return q;
  };
  const empty = () => {
    const q: Record<string, unknown> = {
      eq: () => q,
      in: () => q,
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
    };
    return q;
  };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.uid } } } }) },
    from: (name: string) => ({
      select: (cols: string) => (name === "workouts" ? pulled(cols) : empty()),
      upsert: async (row: Record<string, unknown>) => {
        state.upserts.push({ table: name, row });
        return { error: null };
      },
      delete: () => ({ eq: async () => ({ error: null }) }),
    }),
  };
  return { state, client };
});

vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => server.client }));
vi.stubGlobal("navigator", { onLine: true });
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { flush, pull, setFromRemote } = await import("../sync");

afterAll(() => vi.unstubAllGlobals());

const base = { workout_exercise_id: "we1", set_no: 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: "2026-12-01T10:00:00.000Z" };

function remoteWorkout(sets: Record<string, unknown>[]) {
  const started = new Date(Date.now() - 2 * 864e5).toISOString();
  return {
    id: "w1",
    started_at: started,
    ended_at: started,
    notes: null,
    routine_id: null,
    workout_exercises: [{ id: "we1", workout_id: "w1", exercise_id: "Recumbent_Bike", position: 0, sets }],
  };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  server.state.migrated = true;
  server.state.selects = [];
  server.state.upserts = [];
  server.state.workouts = [];
});

describe("setFromRemote", () => {
  it("keeps time and distance on a cardio set, as numbers", () => {
    expect(setFromRemote({ id: "s", ...base, weight: "0" as never, duration_sec: 1200, distance_km: "6.2" as never })).toEqual({
      id: "s",
      ...base,
      duration_sec: 1200,
      distance_km: 6.2,
    });
    expect(setFromRemote({ id: "s", ...base, duration_sec: null, distance_km: 3 })).toMatchObject({ duration_sec: null, distance_km: 3 });
  });

  it("leaves the cardio fields off a strength set, so it looks as before", () => {
    const row = setFromRemote({ id: "s", ...base, reps: 10, weight: "62.5" as never, duration_sec: null, distance_km: null });
    expect(row).toEqual({ id: "s", ...base, reps: 10, weight: 62.5 });
    expect("duration_sec" in row).toBe(false);
  });
});

describe("pull", () => {
  it("brings cardio time and distance down", async () => {
    server.state.workouts = [remoteWorkout([{ id: "s1", ...base, duration_sec: 1200, distance_km: 6.2 }, { id: "s2", ...base, set_no: 2, reps: 10, weight: 20 }])];
    await pull();
    expect(server.state.selects).toHaveLength(1);
    expect(server.state.selects[0]).toContain("duration_sec, distance_km");
    expect(await db.sets.get("s1")).toMatchObject({ duration_sec: 1200, distance_km: 6.2, reps: 0 });
    const strength = await db.sets.get("s2");
    expect(strength).toMatchObject({ reps: 10, weight: 20 });
    expect(strength && "duration_sec" in strength).toBe(false);
  });

  it("falls back to the old columns on a server without migration 0008", async () => {
    server.state.migrated = false;
    server.state.workouts = [remoteWorkout([{ id: "s2", ...base, reps: 10, weight: 20 }])];
    await pull();
    expect(server.state.selects).toHaveLength(2);
    expect(server.state.selects[1]).not.toContain("duration_sec");
    expect(await db.sets.get("s2")).toMatchObject({ reps: 10, weight: 20 });
  });
});

describe("upload", () => {
  it("sends the cardio fields with a cardio set and leaves them out of a strength set", async () => {
    const { enqueue } = await import("../sync");
    await enqueue([
      { table: "sets", op: "upsert", row: { id: "c1", ...base, duration_sec: 1200, distance_km: null } },
      { table: "sets", op: "upsert", row: { id: "s1", ...base, reps: 8, weight: 40 } },
    ]);
    await flush();
    const sent = server.state.upserts.filter((u) => u.table === "sets").map((u) => u.row);
    expect(sent[0]).toMatchObject({ id: "c1", duration_sec: 1200, distance_km: null });
    expect(Object.keys(sent[1])).not.toContain("duration_sec");
    expect(Object.keys(sent[1])).not.toContain("distance_km");
  });
});
