import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, createUser, deleteUser, type TestUser } from "./local";

// The real sync code against a real database. Only the browser is stood in for:
// IndexedDB, navigator, window, and the client (a signed-in supabase-js client).
const holder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => holder.client }));

const net = { onLine: false };
vi.stubGlobal("navigator", net);
vi.stubGlobal("window", new EventTarget());

const { db } = await import("@/lib/offline/db");
const { deadLetters, deleteWorkout, enqueue, flush, pendingCount, pull } = await import("@/lib/offline/sync");
const { addPastExercises, addPastSet, removePastSets } = await import("@/lib/pastWorkout");

let user: TestUser;
const exerciseId = `it-${randomUUID()}`;

beforeAll(async () => {
  user = await createUser();
  holder.client = user.client;
  // The catalogue is not seeded locally.
  const { error } = await admin.from("exercises").insert({ id: exerciseId, name: "Test press", tiktok_url: "https://example.test" });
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
  // A write queued offline starts its own sync pass, which ends at once because
  // the device is offline. flush() called while that pass is still settling
  // returns that pass (offline, nothing sent) instead of starting a new one, so
  // let it finish first (as queueOffline does in lib/offline/__tests__/sync.test.ts).
  await new Promise((r) => setTimeout(r, 0));
  net.onLine = true;
  await flush();
  expect(await deadLetters()).toEqual([]);
  expect(await pendingCount()).toBe(0);
}

function newWorkout() {
  const ids = { workout: randomUUID(), we: randomUUID(), set: randomUUID() };
  const items = [
    {
      table: "workouts" as const,
      op: "upsert" as const,
      row: { id: ids.workout, started_at: new Date(Date.now() - 3600_000).toISOString(), ended_at: new Date().toISOString(), notes: "first", routine_id: null },
    },
    { table: "workout_exercises" as const, op: "upsert" as const, row: { id: ids.we, workout_id: ids.workout, exercise_id: exerciseId, position: 0 } },
    {
      table: "sets" as const,
      op: "upsert" as const,
      row: { id: ids.set, workout_exercise_id: ids.we, set_no: 1, reps: 10, weight: 62.5, is_warmup: false, rir: null, completed_at: new Date().toISOString() },
    },
  ];
  return { ids, items };
}

const serverNotes = async (id: string) => (await admin.from("workouts").select("notes").eq("id", id)).data;

describe("sync with a real database", () => {
  it("pushes sets and exercises added to a finished workout, and the removal of a blank one", async () => {
    const { ids, items } = newWorkout();
    await db.workouts.put(items[0].row as never);
    await db.workout_exercises.put(items[1].row as never);
    await db.sets.put(items[2].row as never);
    await enqueue(items);
    await goOnlineAndFlush();
    net.onLine = false;
    const added = await addPastSet(ids.we);
    const [kept, blank] = await addPastExercises(ids.workout, [exerciseId, exerciseId]);
    await goOnlineAndFlush();
    const serverSets = async () => ((await user.client.from("sets").select("id")).data ?? []).map((s) => s.id);
    expect(await serverSets()).toEqual(expect.arrayContaining([ids.set, added, kept, blank]));
    await removePastSets([blank]);
    await goOnlineAndFlush();
    expect(await serverSets()).not.toContain(blank);
    const { data } = await user.client.from("workout_exercises").select("position").eq("workout_id", ids.workout).order("position");
    expect(data).toEqual([{ position: 0 }, { position: 1 }]);
  });

  it("removes a set and an exercise on a second device that still has them", async () => {
    const { ids, items } = newWorkout();
    await db.workouts.put(items[0].row as never);
    await db.workout_exercises.put(items[1].row as never);
    await db.sets.put(items[2].row as never);
    await enqueue(items);
    const extra = (await addPastSet(ids.we))!;
    const [lone] = await addPastExercises(ids.workout, [exerciseId]);
    await goOnlineAndFlush();
    // The second device: this store as it is now, put back after the first device has removed the rows.
    const wes = await db.workout_exercises.toArray();
    const sets = await db.sets.toArray();
    expect(sets).toHaveLength(3);
    net.onLine = false;
    await removePastSets([extra, lone]);
    await goOnlineAndFlush();
    await db.workout_exercises.bulkPut(wes);
    await db.sets.bulkPut(sets);
    await pull();
    // This workout's rows only: the pull also brings the workouts of the tests above.
    expect(await db.workout_exercises.where("workout_id").equals(ids.workout).primaryKeys()).toEqual([ids.we]);
    expect(await db.sets.where("workout_exercise_id").anyOf(wes.map((e) => e.id)).primaryKeys()).toEqual([ids.set]);
    expect(await db.sets.bulkGet([extra, lone])).toEqual([undefined, undefined]);
    expect(await db.workouts.get(ids.workout)).toBeTruthy();
  });

  it("pushes a workout queued offline, with its exercise and set", async () => {
    const { ids, items } = newWorkout();
    await enqueue(items);
    await goOnlineAndFlush();
    const { data } = await admin.from("sets").select("weight, reps, user_id").eq("id", ids.set);
    expect(data).toEqual([{ weight: 62.5, reps: 10, user_id: user.id }]);
  });

  it("pulls a change made elsewhere into the local store", async () => {
    const { ids, items } = newWorkout();
    await enqueue(items);
    await goOnlineAndFlush();
    await admin.from("workouts").update({ notes: "other device" }).eq("id", ids.workout);
    await pull();
    expect((await db.workouts.get(ids.workout))?.notes).toBe("other device");
    expect((await db.sets.get(ids.set))?.weight).toBe(62.5);
  });

  it("lets the last write win over a change made elsewhere", async () => {
    const { ids, items } = newWorkout();
    await enqueue(items);
    await goOnlineAndFlush();
    await admin.from("workouts").update({ notes: "other device" }).eq("id", ids.workout);
    net.onLine = false;
    await enqueue([{ ...items[0], row: { ...items[0].row, notes: "this device" } }]);
    await goOnlineAndFlush();
    expect(await serverNotes(ids.workout)).toEqual([{ notes: "this device" }]);
  });

  it("deletes a workout on the server, with its sets", async () => {
    const { ids, items } = newWorkout();
    await enqueue(items);
    await goOnlineAndFlush();
    await deleteWorkout(ids.workout);
    await goOnlineAndFlush();
    expect(await serverNotes(ids.workout)).toEqual([]);
    expect((await admin.from("sets").select("id").eq("id", ids.set)).data).toEqual([]);
  });

  it("uploads a planned day with the columns added by later migrations", async () => {
    const id = randomUUID();
    await enqueue([
      {
        table: "planned_days",
        op: "upsert",
        row: { id, date: "2030-01-15", routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: "2030-01-14", reminder_time: "07:30", created_at: new Date().toISOString() },
      },
    ]);
    await goOnlineAndFlush();
    const { data } = await admin.from("planned_days").select("moved_from, was_marked, reminder_time").eq("id", id);
    expect(data).toEqual([{ moved_from: "2030-01-14", was_marked: false, reminder_time: "07:30:00" }]);
  });
});
