// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Catch up on a device that syncs with an account: the copies are tidied only
// after a pull has brought the device up to date, and the old browser-only data
// is queued for upload only for the account that owns the device.
const session = vi.hoisted(() => ({ uid: null as string | null }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({ auth: { getSession: async () => ({ data: { session: session.uid ? { user: { id: session.uid } } : null } }) } }),
}));

const { db } = await import("../offline/db");
const { OWNER_KEY } = await import("../offline/owner");
const { CATCH_UP_ADDED_KEY } = await import("../catchUp");
const { copyExercises, recordAdded, tidyCatchUp } = await import("../catchUpWeek");
const { createRoutine, getRoutine } = await import("../routines");
const { getDay, planDay } = await import("../planner");

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date(2026, 9, 14, 12);
const NEXT_WED = new Date(2026, 9, 21, 12);
const FRI = "2026-10-16";

beforeEach(async () => {
  localStorage.clear();
  session.uid = null;
  // Offline, so nothing queued tries to upload during the test.
  vi.stubGlobal("navigator", { onLine: false });
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.meta.put({ key: OWNER_KEY, value: OWNER });
});

describe("tidying waits for a pull", () => {
  it("leaves the copies alone at app start, and tidies them after a pull", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }] });
    await planDay(FRI, base);
    const copy = await createRoutine({ name: "Push + catch up", source: "ai", favorite: false, exercises: copyExercises((await getRoutine(base))!.exercises, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }]) });
    await planDay(FRI, copy);
    await recordAdded(FRI, copy, [{ exercise_id: "row", target_sets: 3, target_reps: "8" }], (await getRoutine(base))!);
    vi.useRealTimers();
    await tidyCatchUp(NEXT_WED);
    expect((await getDay(FRI))!.routine_id).toBe(copy);
    await tidyCatchUp(NEXT_WED, true);
    expect((await getDay(FRI))!.routine_id).toBe(base);
    expect(await getRoutine(copy)).toBeUndefined();
  });
});

describe("moving the old data in on a device that syncs", () => {
  const legacy = async () => {
    await db.meta.put({ key: CATCH_UP_ADDED_KEY, value: { [FRI]: { routine_id: "r1", sets: 2 } } });
  };

  it("queues it when the owner is signed in", async () => {
    session.uid = OWNER;
    await legacy();
    await tidyCatchUp(NOW);
    expect((await db.catch_up_weeks.get("2026-10-12"))!.data.added[FRI].sets).toBe(2);
    expect((await db.outbox.toArray()).map((i) => i.table)).toEqual(["catch_up_weeks"]);
  });

  it("keeps it on the device without queuing it when another account, or none, is signed in", async () => {
    for (const uid of ["22222222-2222-4222-8222-222222222222", null]) {
      await db.catch_up_weeks.clear();
      session.uid = uid;
      await legacy();
      await tidyCatchUp(NOW);
      expect((await db.catch_up_weeks.get("2026-10-12"))!.data.added[FRI].sets).toBe(2);
      expect(await db.outbox.count()).toBe(0);
      expect(await db.meta.get(CATCH_UP_ADDED_KEY)).toBeUndefined();
    }
  });
});
