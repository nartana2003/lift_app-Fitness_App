import "fake-indexeddb/auto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

// Rejected sync items are reported with the table and error code only. Fake Supabase, no network.

const reply = vi.hoisted(() => ({ error: null as { code?: string; message: string } | null, status: 400, during: async () => {} }));
const reportFailure = vi.hoisted(() => vi.fn());
vi.mock("../../monitoring/report", () => ({ reportFailure }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "11111111-1111-4111-8111-111111111111" } } } }) },
    from: () => ({
      upsert: async () => {
        const { error, status } = reply;
        await reply.during();
        return { error, status: error ? status : 201 };
      },
    }),
  }),
}));
vi.stubGlobal("navigator", { onLine: true });
vi.stubGlobal("window", new EventTarget());

const { db } = await import("../db");
const { flush, deadLetters, MAX_TRANSIENT_RETRIES } = await import("../sync");

afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  reportFailure.mockClear();
  Object.assign(reply, { error: null, status: 400, during: async () => {} });
  await db.outbox.clear();
  await db.meta.clear();
});

const queueWorkout = () =>
  db.outbox.bulkAdd([
    { table: "workouts", op: "upsert", row: { id: "w1", notes: "leg day" }, created_at: "2026-01-01T00:00:00Z" },
    { table: "workout_exercises", op: "upsert", row: { id: "we1", workout_id: "w1" }, created_at: "2026-01-01T00:00:00Z" },
  ]);

it("reports each table once with the code, never the message or the row", async () => {
  reply.error = { code: "23505", message: "Key (notes)=(leg day) already exists" };
  await queueWorkout();
  await flush();
  expect(await deadLetters()).toHaveLength(2);
  expect(reportFailure.mock.calls).toEqual([
    ["sync", { table: "workouts", code: "23505" }],
    ["sync", { table: "workout_exercises", code: "23505" }],
  ]);
});

it("reports nothing when the items are sent or will be retried", async () => {
  reply.error = null;
  await queueWorkout();
  await flush();
  reply.error = { message: "network" };
  await queueWorkout();
  await flush();
  expect(await deadLetters()).toHaveLength(0);
  expect(reportFailure).not.toHaveBeenCalled();
});

it("reports nothing for an item that a newer write of the same row replaced while it was sent", async () => {
  const item = (value: number) => ({ table: "measurements" as const, op: "upsert" as const, row: { id: "m1", value }, created_at: "2026-01-01T00:00:00Z" });
  reply.error = { code: "23505", message: "dup" };
  reply.during = async () => {
    // The first upload is in flight: queue the newer write, which the server accepts.
    Object.assign(reply, { error: null, during: async () => {} });
    await db.outbox.add(item(2));
  };
  await db.outbox.add(item(1));
  await flush();
  expect(await db.outbox.count()).toBe(0);
  expect(await deadLetters()).toEqual([]);
  expect(reportFailure).not.toHaveBeenCalled();
});

it("reports the HTTP status when the rejection has no string code", async () => {
  // An error without a code is only given up on when the server keeps answering 5xx (the retry cap).
  reply.error = { code: 500 as unknown as string, message: "leg day" };
  reply.status = 500;
  await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "m2" }, created_at: "2026-01-01T00:00:00Z" });
  for (let i = 0; i < MAX_TRANSIENT_RETRIES; i++) await flush();
  expect(await deadLetters()).toHaveLength(1);
  expect(reportFailure.mock.calls).toEqual([["sync", { table: "measurements", code: "HTTP 500" }]]);
});
