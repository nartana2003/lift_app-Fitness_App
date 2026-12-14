import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createUser, deleteUser, type TestUser } from "./local";

// Cardio time and distance on sets, and cardio records (migration 0008), with
// the real sync code against a real database.
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, enqueue, flush, pendingCount, pull } = await import("@/lib/offline/sync");

let user: TestUser;
const exerciseId = `it-cardio-${randomUUID()}`;

beforeAll(async () => {
  user = await createUser();
  holder.client = user.client;
  const { error } = await admin.from("exercises").insert({ id: exerciseId, name: "Test bike", tiktok_url: "https://example.test", category: "cardio" });
  if (error) throw error;
});

beforeEach(async () => {
  net.onLine = false;
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterAll(async () => {
  await deleteUser(user);
  await admin.from("exercises").delete().eq("id", exerciseId);
  vi.unstubAllGlobals();
});

async function goOnlineAndFlush() {
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
  expect(await deadLetters()).toEqual([]);
  expect(await pendingCount()).toBe(0);
}

function workoutWith(sets: Record<string, unknown>[]) {
  const ids = { workout: randomUUID(), we: randomUUID() };
  const at = new Date().toISOString();
  return {
    ids,
    items: [
      { table: "workouts" as const, op: "upsert" as const, row: { id: ids.workout, started_at: new Date(Date.now() - 3600_000).toISOString(), ended_at: at, notes: null, routine_id: null } },
      { table: "workout_exercises" as const, op: "upsert" as const, row: { id: ids.we, workout_id: ids.workout, exercise_id: exerciseId, position: 0 } },
      ...sets.map((s, i) => ({
        table: "sets" as const,
        op: "upsert" as const,
        row: { workout_exercise_id: ids.we, set_no: i + 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: at, ...s },
      })),
    ],
  };
}

describe("cardio sets with a real database", () => {
  it("uploads time and distance, and a strength set without them", async () => {
    const cardio = randomUUID();
    const timeOnly = randomUUID();
    const strength = randomUUID();
    const { items } = workoutWith([
      { id: cardio, duration_sec: 1200, distance_km: 6.25 },
      { id: timeOnly, duration_sec: 300, distance_km: null },
      { id: strength, reps: 10, weight: 20 },
    ]);
    await enqueue(items);
    await goOnlineAndFlush();
    const { data } = await admin.from("sets").select("id, reps, weight, duration_sec, distance_km").in("id", [cardio, timeOnly, strength]);
    const byId = new Map((data ?? []).map((r) => [r.id, r]));
    expect(byId.get(cardio)).toMatchObject({ reps: 0, weight: 0, duration_sec: 1200, distance_km: 6.25 });
    expect(byId.get(timeOnly)).toMatchObject({ duration_sec: 300, distance_km: null });
    expect(byId.get(strength)).toMatchObject({ reps: 10, weight: 20, duration_sec: null, distance_km: null });
  });

  it("pulls time and distance down to a new device; strength sets come down as before", async () => {
    const cardio = randomUUID();
    const strength = randomUUID();
    const { items } = workoutWith([{ id: cardio, duration_sec: 1500, distance_km: 5.5 }, { id: strength, reps: 8, weight: 40 }]);
    await enqueue(items);
    await goOnlineAndFlush();
    await Promise.all(db.tables.map((t) => t.clear()));
    await pull();
    expect(await db.sets.get(cardio)).toMatchObject({ duration_sec: 1500, distance_km: 5.5, reps: 0 });
    const s = await db.sets.get(strength);
    expect(s).toMatchObject({ reps: 8, weight: 40 });
    expect(s && "duration_sec" in s).toBe(false);
  });

  it("accepts the cardio record types next to the strength ones", async () => {
    const set = randomUUID();
    const { items } = workoutWith([{ id: set, duration_sec: 1500, distance_km: 5.5 }]);
    const record = (type: string, value: number) => ({
      table: "personal_records" as const,
      op: "upsert" as const,
      row: { id: randomUUID(), exercise_id: exerciseId, type, value, reps: null, weight: null, set_id: set, achieved_at: new Date().toISOString() },
    });
    await enqueue([...items, record("duration", 1500), record("distance", 5.5), record("pace", 272.7)]);
    await goOnlineAndFlush();
    const { data } = await admin.from("personal_records").select("type, value").eq("set_id", set).order("type");
    expect(data).toEqual([
      { type: "distance", value: 5.5 },
      { type: "duration", value: 1500 },
      { type: "pace", value: 272.7 },
    ]);
  });

  it("the database refuses impossible values and unknown record types", async () => {
    const { ids, items } = workoutWith([]);
    await enqueue(items);
    await goOnlineAndFlush();
    const base = { workout_exercise_id: ids.we, set_no: 1, user_id: user.id };
    expect((await admin.from("sets").insert({ ...base, id: randomUUID(), duration_sec: -1 })).error?.code).toBe("23514");
    expect((await admin.from("sets").insert({ ...base, id: randomUUID(), duration_sec: 86401 })).error?.code).toBe("23514");
    expect((await admin.from("sets").insert({ ...base, id: randomUUID(), distance_km: 1000.5 })).error?.code).toBe("23514");
    const pr = { user_id: user.id, exercise_id: exerciseId, value: 1 };
    expect((await admin.from("personal_records").insert({ ...pr, type: "speed" })).error?.code).toBe("23514");
    expect((await admin.from("personal_records").insert({ ...pr, type: "weight" })).error).toBeNull();
  });
});
