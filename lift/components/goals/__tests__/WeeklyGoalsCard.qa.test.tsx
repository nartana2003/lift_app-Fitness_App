// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import { createRoutine, getRoutine, listRoutines } from "@/lib/routines";
import { getDay, planDay, clearDay } from "@/lib/planner";
import { getActive, startWorkout } from "@/lib/workout";
import { flush } from "@/lib/offline/sync";
import { MAX_WEEK_BYTES } from "@/lib/offline/remote";
import { addedStands } from "@/lib/catchUpWeek";
import type { MuscleGroup } from "@/lib/muscles";

vi.mock("@/lib/catalogue", () => ({ useCatalogue: () => ({ loading: false, exercises: [], get: () => undefined }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { addToDay } from "@/components/goals/WeeklyGoalsCard";

const NOW = new Date(2026, 9, 14, 12, 0, 0);
const MON = "2026-10-12";
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const add = (date: string, id: string, sets: number, muscle: MuscleGroup = "Chest", extra: object = {}) => ({ exercise_id: id, muscle, date, sets, reason: "", ...extra });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const snapshot = async () => ({
  routines: await db.routines.toArray(),
  rex: await db.routine_exercises.toArray(),
  days: await db.planned_days.toArray(),
  weeks: await db.catch_up_weeks.toArray(),
  outbox: (await db.outbox.toArray()).map((o) => ({ table: o.table, op: o.op, id: (o.row as { id?: string }).id })),
});
const exs = async (id: string | null) => (id ? (await getRoutine(id))!.exercises.map((e) => [e.exercise_id, e.target_sets]) : null);

describe("addToDay QA: concurrency", () => {
  it("two concurrent adds on one date with different exercises keep both, no duplicate", async () => {
    const [a, b] = await Promise.all([addToDay(WED, [add(WED, "bench", 2)], NOW), addToDay(WED, [add(WED, "row", 3, "Back")], NOW)]);
    expect(a).toMatch(/Planned a catch-up/);
    expect(b).toMatch(/Added to Catch up/);
    const day = await getDay(WED);
    expect(await exs(day!.routine_id)).toEqual([["bench", 2], ["row", 3]]);
    // the first copy was replaced, not left behind
    expect((await listRoutines()).map((r) => r.name)).toEqual(["Catch up"]);
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(wk.added[WED].sets).toBe(5);
    expect(wk.done.sort()).toEqual([`${WED}|bench`, `${WED}|row`]);
  });

  it("three overlapping adds with overlapping exercises add each part exactly once", async () => {
    await Promise.all([
      addToDay(FRI, [add(FRI, "bench", 2), add(FRI, "row", 1, "Back")], NOW),
      addToDay(FRI, [add(FRI, "row", 1, "Back"), add(FRI, "fly", 4)], NOW),
      addToDay(FRI, [add(FRI, "bench", 2)], NOW),
    ]);
    const day = await getDay(FRI);
    expect(await exs(day!.routine_id)).toEqual([["bench", 2], ["row", 1], ["fly", 4]]);
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(wk.added[FRI].sets).toBe(7);
    expect(new Set(wk.done).size).toBe(wk.done.length);
  });

  it("concurrent adds on different dates do not interfere", async () => {
    await Promise.all([addToDay(WED, [add(WED, "bench", 2)], NOW), addToDay(THU, [add(THU, "row", 3, "Back")], NOW), addToDay(FRI, [add(FRI, "fly", 1)], NOW)]);
    expect(await exs((await getDay(WED))!.routine_id)).toEqual([["bench", 2]]);
    expect(await exs((await getDay(THU))!.routine_id)).toEqual([["row", 3]]);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["fly", 1]]);
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(Object.keys(wk.added).sort()).toEqual([WED, THU, FRI]);
    expect(wk.done.length).toBe(3);
    expect(await db.routines.count()).toBe(3);
  });

  it("a rejected add (day passed) does not break the lock chain for the next add on that date", async () => {
    const late = new Date(2026, 9, 15, 0, 0, 1);
    const [ok, bad, ok2] = await Promise.allSettled([
      addToDay(WED, [add(WED, "bench", 2)], NOW),
      addToDay(WED, [add(WED, "row", 3, "Back")], late),
      addToDay(WED, [add(WED, "fly", 1)], NOW),
    ]);
    expect(ok.status).toBe("fulfilled");
    expect(bad.status).toBe("rejected");
    expect(ok2.status).toBe("fulfilled");
    expect(await exs((await getDay(WED))!.routine_id)).toEqual([["bench", 2], ["fly", 1]]);
    expect((await listRoutines()).length).toBe(1);
  });

  it("an add while another transaction writes other rows and flush runs loses neither", async () => {
    const remote = { id: "remote-r", name: "Pulled", day_label: null, source: "manual" as const, kind: "routine" as const, source_url: null, platform: null, thumbnail_url: null, creator: null, notes: null, created_at: new Date().toISOString() };
    const pulling = db.transaction("rw", db.routines, db.planned_days, async () => {
      await db.routines.put(remote);
      await db.planned_days.put({ id: "pd-thu", date: THU, routine_id: "remote-r", status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: NOW.toISOString() });
    });
    const [msg] = await Promise.all([addToDay(WED, [add(WED, "bench", 2)], NOW), pulling, flush()]);
    expect(msg).toMatch(/Planned/);
    expect((await db.routines.toArray()).map((r) => r.name).sort()).toEqual(["Catch up", "Pulled"]);
    expect((await getDay(THU))!.routine_id).toBe("remote-r");
    expect((await getDay(WED))!.routine_id).toBeTruthy();
  });

  it("a pulled change to the same day made just before the add is respected (copy is based on the pulled routine)", async () => {
    const pulled = await createRoutine({ name: "Pulled", exercises: [{ exercise_id: "squat", target_sets: 3 }] });
    await planDay(FRI, pulled);
    await addToDay(FRI, [add(FRI, "bench", 2)], NOW);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["squat", 3], ["bench", 2]]);
    expect(await exs(pulled)).toEqual([["squat", 3]]);
  });
});

describe("addToDay QA: failure at each step leaves nothing", () => {
  async function setup() {
    const id = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, id);
    return id;
  }
  const cases: [string, () => { mockRestore: () => void }][] = [
    ["createRoutine (routines.put)", () => vi.spyOn(db.routines, "put").mockRejectedValueOnce(new Error("boom"))],
    ["createRoutine (routine_exercises.bulkPut)", () => vi.spyOn(db.routine_exercises, "bulkPut").mockRejectedValueOnce(new Error("boom"))],
    ["planDay (planned_days.put)", () => vi.spyOn(db.planned_days, "put").mockRejectedValueOnce(new Error("boom"))],
    ["recordAdded (catch_up_weeks.put)", () => vi.spyOn(db.catch_up_weeks, "put").mockRejectedValueOnce(new Error("boom"))],
    ["outbox write (outbox.bulkAdd)", () => vi.spyOn(db.outbox, "bulkAdd").mockRejectedValueOnce(new Error("boom"))],
  ];
  for (const [name, spy] of cases) {
    it(`a failure in ${name} on a planned day changes nothing`, async () => {
      await setup();
      const before = await snapshot();
      const s = spy();
      await expect(addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW)).rejects.toBeDefined();
      s.mockRestore();
      expect(await snapshot()).toEqual(before);
    });
    it(`a failure in ${name} on a free day changes nothing`, async () => {
      const before = await snapshot();
      const s = spy();
      await expect(addToDay(THU, [add(THU, "row", 3, "Back")], NOW)).rejects.toBeDefined();
      s.mockRestore();
      expect(await snapshot()).toEqual(before);
    });
  }

  it("a failure in deleteRoutine of the replaced copy undoes the second add completely", async () => {
    await setup();
    await addToDay(FRI, [add(FRI, "bench", 2)], NOW);
    const before = await snapshot();
    const s = vi.spyOn(db.routines, "delete").mockRejectedValueOnce(new Error("boom"));
    await expect(addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW)).rejects.toBeDefined();
    s.mockRestore();
    expect(await snapshot()).toEqual(before);
    // and a retry works and is the only copy
    await addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW);
    expect((await listRoutines()).map((r) => r.name).sort()).toEqual(["Push", "Push + catch up"]);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["bench", 6], ["row", 3]]);
  });

  it("after a failure the same date is not stuck: the next add is not blocked", async () => {
    const s = vi.spyOn(db.planned_days, "put").mockRejectedValueOnce(new Error("boom"));
    await expect(addToDay(WED, [add(WED, "bench", 2)], NOW)).rejects.toBeDefined();
    s.mockRestore();
    await expect(addToDay(WED, [add(WED, "bench", 2)], NOW)).resolves.toMatch(/Planned/);
  });

  it("outbox is not polluted after a failed add even when a later add succeeds (each row once)", async () => {
    const s = vi.spyOn(db.catch_up_weeks, "put").mockRejectedValueOnce(new Error("boom"));
    await expect(addToDay(WED, [add(WED, "bench", 2)], NOW)).rejects.toBeDefined();
    s.mockRestore();
    await addToDay(WED, [add(WED, "bench", 2)], NOW);
    const keys = (await snapshot()).outbox.map((o) => `${o.table}|${o.op}|${o.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect((await snapshot()).outbox.filter((o) => o.table === "routines")).toHaveLength(1);
  });
});

describe("addToDay QA: outbox order and sums", () => {
  it("outbox queues routine before its exercises before the planned day, and the week record last", async () => {
    await addToDay(WED, [add(WED, "bench", 2)], NOW);
    const order: string[] = (await db.outbox.orderBy("seq").toArray()).map((o) => o.table);
    const i = (t: string) => order.indexOf(t);
    expect(i("routines")).toBeLessThan(i("routine_exercises"));
    expect(i("routine_exercises")).toBeLessThan(i("planned_days"));
    expect(i("planned_days")).toBeLessThan(i("catch_up_weeks"));
  });

  it("on a replaced copy the delete comes after its upserts are dropped and no upsert of the deleted routine remains", async () => {
    const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, base);
    await addToDay(FRI, [add(FRI, "bench", 2)], NOW);
    const firstCopy = (await getDay(FRI))!.routine_id!;
    await addToDay(FRI, [add(FRI, "row", 1, "Back")], NOW);
    const out = await db.outbox.orderBy("seq").toArray();
    const ofCopy = (out as { table: string; op: string; row: Record<string, unknown> }[]).filter((o) => (o.table === "routines" && (o.row as { id: string }).id === firstCopy) || (o.table === "routine_exercises" && (o.row as { routine_id?: string }).routine_id === firstCopy));
    expect(ofCopy.filter((o) => o.op === "upsert")).toEqual([]);
    expect(ofCopy.filter((o) => o.op === "delete")).toHaveLength(1);
    // the planned day upsert points at the surviving copy, never the deleted one
    const lastDay = [...out].reverse().find((o) => o.table === "planned_days")!;
    expect((lastDay.row as { routine_id: string }).routine_id).toBe((await getDay(FRI))!.routine_id);
  });

  it("the recorded sets equal the sum of everything added across several adds, and match the routine's added sets", async () => {
    const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, base);
    await addToDay(FRI, [add(FRI, "bench", 2)], NOW);
    await addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW);
    await addToDay(FRI, [add(FRI, "fly", 5)], NOW);
    await addToDay(FRI, [add(FRI, "bench", 2), add(FRI, "row", 3, "Back")], NOW); // repeats
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(wk.added[FRI].sets).toBe(10);
    const copy = (await getRoutine((await getDay(FRI))!.routine_id!))!;
    expect(copy.exercises.reduce((n, e) => n + e.target_sets, 0) - 4).toBe(10);
    expect((wk.added[FRI].extra ?? []).reduce((n, e) => n + e.target_sets, 0)).toBe(10);
    expect(wk.added[FRI].base_id).toBe(base);
  });
});

describe("addToDay QA: reload, re-plan, near the size limit", () => {
  it("after a reload (fresh modules, empty lock map) a repeat relies on addedStands and adds nothing", async () => {
    await addToDay(WED, [add(WED, "bench", 2)], NOW);
    const before = await snapshot();
    vi.resetModules();
    const fresh = await import("@/components/goals/WeeklyGoalsCard");
    expect(await fresh.addToDay(WED, [add(WED, "bench", 2)], NOW)).toBe(`Already added to ${new Date(WED + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" })}.`);
    expect(await snapshot()).toEqual(before);
  });

  it("copy, re-plan, add again: the old record no longer stands and the add goes in once more", async () => {
    const base = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await planDay(FRI, base);
    await addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW);
    await planDay(FRI, base);
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(addedStands(wk, await db.planned_days.toArray(), FRI)).toBe(false);
    await addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["bench", 4], ["row", 3]]);
    // sets recorded must not double count the freed first add
    const wk2 = (await db.catch_up_weeks.get(MON))!.data;
    expect(wk2.added[FRI].sets).toBe(3);
    expect(new Set(wk2.done).size).toBe(wk2.done.length);
  });

  it("clearing the day then adding again gives a fresh Catch up routine", async () => {
    await addToDay(WED, [add(WED, "bench", 2)], NOW);
    await clearDay(WED);
    const msg = await addToDay(WED, [add(WED, "bench", 2)], NOW);
    expect(msg).not.toMatch(/Already/);
    expect(await exs((await getDay(WED))!.routine_id)).toEqual([["bench", 2]]);
  });

  it("a finished or skipped day is left alone", async () => {
    await planDay(FRI, await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }] }));
    const row = (await getDay(FRI))!;
    await db.planned_days.put({ ...row, status: "skipped" });
    const before = await snapshot();
    expect(await addToDay(FRI, [add(FRI, "row", 3, "Back")], NOW)).toMatch(/finished or skipped/);
    expect(await snapshot()).toEqual(before);
  });

  it("an add just under the week row limit works; just over leaves nothing", async () => {
    const enc = new TextEncoder();
    const empty = { plan: null, swaps: { k: "" }, added: {}, done: [] };
    const base = enc.encode(JSON.stringify(empty)).length;
    await db.catch_up_weeks.put({ week: MON, data: { ...empty, swaps: { k: "a".repeat(MAX_WEEK_BYTES - base - 600) } }, updated_at: NOW.toISOString() });
    await expect(addToDay(WED, [add(WED, "bench", 2)], NOW)).resolves.toMatch(/Planned/);

    await db.catch_up_weeks.put({ week: MON, data: { ...empty, swaps: { k: "a".repeat(MAX_WEEK_BYTES - base - 5) } }, updated_at: NOW.toISOString() });
    await clearDay(WED);
    const before = await snapshot();
    await expect(addToDay(THU, [add(THU, "row", 3, "Back")], NOW)).rejects.toThrow("Catch up record not saved");
    expect(await snapshot()).toEqual(before);
  });
});

describe("addToDay QA: today with a workout, swaps", () => {
  it("today with an active workout never plans a day or routine and counts sets once across concurrent calls", async () => {
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "bench", target_sets: 2 }] });
    const items = [add(WED, "bench", 3), add(WED, "row", 2, "Back")];
    const [a, b, c] = await Promise.all([addToDay(WED, items, NOW), addToDay(WED, items, NOW), addToDay(WED, items, NOW)]);
    expect([a, b, c].filter((m) => /^Added 5 sets/.test(m))).toHaveLength(1);
    expect([a, b, c].filter((m) => /^Already added/.test(m))).toHaveLength(2);
    expect((await getActive())!.exercises.map((e) => [e.exercise_id, e.sets.length])).toEqual([["bench", 5], ["row", 2]]);
    expect(await db.routines.count()).toBe(0);
    expect(await db.planned_days.count()).toBe(0);
    expect(await db.catch_up_weeks.count()).toBe(0);
  });

  it("an active workout today does not block adding to a later day", async () => {
    await startWorkout({ name: "Now", exercises: [{ exercise_id: "bench", target_sets: 2 }] });
    expect(await addToDay(THU, [add(THU, "row", 2, "Back")], NOW)).toMatch(/Planned/);
    expect((await getActive())!.exercises).toHaveLength(1);
  });

  it("today with no active workout plans the day normally", async () => {
    expect(await addToDay(WED, [add(WED, "bench", 2)], NOW)).toMatch(/Planned/);
    expect((await getDay(WED))!.status).toBe("planned");
  });

  it("swap picks combined with an add: each part is its own key, repeated adds do not duplicate, new parts join the exercise", async () => {
    const swapped = add(FRI, "row", 3, "Back", { parts: [{ key: `${FRI}|row|bench`, sets: 3 }] });
    await addToDay(FRI, [swapped], NOW);
    await addToDay(FRI, [swapped], NOW);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["row", 3]]);
    // the plan's own row suggestion joins the swap pick on the same exercise
    const joined = add(FRI, "row", 5, "Back", { parts: [{ key: `${FRI}|row|bench`, sets: 3 }, { key: `${FRI}|row`, sets: 2 }] });
    await addToDay(FRI, [joined], NOW);
    expect(await exs((await getDay(FRI))!.routine_id)).toEqual([["row", 5]]);
    const wk = (await db.catch_up_weeks.get(MON))!.data;
    expect(wk.done.sort()).toEqual([`${FRI}|row`, `${FRI}|row|bench`]);
    expect(wk.added[FRI].sets).toBe(5);
  });

  it("additions for other dates in the same call are ignored", async () => {
    await addToDay(WED, [add(WED, "bench", 2), add(THU, "row", 3, "Back")], NOW);
    expect(await getDay(THU)).toBeUndefined();
    expect(await exs((await getDay(WED))!.routine_id)).toEqual([["bench", 2]]);
  });

  it("empty additions change nothing", async () => {
    const before = await snapshot();
    expect(await addToDay(WED, [], NOW)).toBe("Nothing to add.");
    expect(await snapshot()).toEqual(before);
  });
});
