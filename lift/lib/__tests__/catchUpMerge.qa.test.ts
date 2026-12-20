import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { createRoutine } from "../routines";
import { livePlan, recordAdded, savePlan, reconcilePlan, type PlanToSave } from "../catchUpWeek";
import { swapKey } from "../catchUpSwaps";
import { MAX_SETS, type CatchUpAddition } from "../catchUp";
import type { MuscleGroup } from "../muscles";
import type { PlannedDayRow } from "../offline/db";

const MON = "2026-10-12";
const WED = "2026-10-14";
const FRI = "2026-10-16";
const add = (date: string, id: string, sets: number, muscle: MuscleGroup = "Chest", in_routine = false): CatchUpAddition => ({ exercise_id: id, muscle, date, sets, reason: "", in_routine, also: [] });
const plan = (additions: CatchUpAddition[], days = [...new Set(additions.map((a) => a.date))]): PlanToSave => ({ trainingDays: days, additions });
const fresh = (additions: CatchUpAddition[], unmet: { muscle: MuscleGroup; sets: number }[] = [], days = [...new Set(additions.map((a) => a.date))]) => ({ trainingDays: days, additions, unmet });
const week = async () => (await db.catch_up_weeks.get(MON))!.data;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("putPlan: reconciled keeps swaps and marks", () => {
  it("a reconciled save keeps the saved swap and Added mark", async () => {
    await savePlan(MON, plan([add(WED, "bench", 3)]));
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench", target_sets: 3, target_reps: "8" }] });
    await db.catch_up_weeks.update(MON, { data: { ...(await week()), swaps: { [swapKey(WED, "bench")]: "dip" } } });
    await recordAdded(WED, id, [{ exercise_id: "bench", target_sets: 3, target_reps: "8" }], null, [swapKey(WED, "bench")]);
    await savePlan(MON, plan([add(WED, "bench", 3), add(FRI, "row", 2, "Back")]), false, true);
    const d = await week();
    expect(d.swaps).toEqual({ [swapKey(WED, "bench")]: "dip" });
    expect(d.done).toEqual([swapKey(WED, "bench")]);
    expect(d.plan!.additions).toHaveLength(2);
    expect(d.added[WED]).toBeDefined();
  });

  it("without reconciled or fresh the saved plan is kept", async () => {
    await savePlan(MON, plan([add(WED, "bench", 3)]));
    await savePlan(MON, plan([add(FRI, "row", 2, "Back")]));
    expect((await week()).plan!.additions.map((a) => a.exercise_id)).toEqual(["bench"]);
  });

  it("fresh drops swaps and done keys of days without an added record, keeps days with one", async () => {
    await savePlan(MON, plan([add(WED, "bench", 3), add(FRI, "row", 2, "Back")]));
    const id = await createRoutine({ name: "Catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench", target_sets: 3, target_reps: "8" }] });
    await recordAdded(WED, id, [{ exercise_id: "bench", target_sets: 3, target_reps: "8" }], null, [swapKey(WED, "bench")]);
    await db.catch_up_weeks.update(MON, { data: { ...(await week()), swaps: { x: "y" }, done: [swapKey(WED, "bench"), swapKey(FRI, "row")] } });
    await savePlan(MON, plan([add(FRI, "fly", 2)]), true);
    const d = await week();
    expect(d.swaps).toEqual({});
    expect(d.done).toEqual([swapKey(WED, "bench")]);
    expect(d.plan!.additions.map((a) => a.exercise_id)).toEqual(["fly"]);
    expect(d.added[WED]).toBeDefined();
  });

  it("fresh with no saved plan does not touch done keys", async () => {
    await db.catch_up_weeks.put({ week: MON, data: { plan: null, swaps: { a: "b" }, added: {}, done: ["2026-10-15|x"] }, updated_at: "2026-10-12T00:00:00.000Z" });
    await savePlan(MON, plan([add(FRI, "fly", 2)]), true);
    const d = await week();
    expect(d.done).toEqual(["2026-10-15|x"]);
    expect(d.swaps).toEqual({ a: "b" });
  });
});

describe("reconcilePlan top-up limits", () => {
  it("never grows a twin past MAX_SETS, even when the fresh plan lists more", () => {
    const saved = plan([add(WED, "bench", 2)]);
    const f = fresh([add(WED, "bench", 9)]);
    const r = reconcilePlan(saved, f, () => false);
    for (const a of r.additions) expect(a.sets).toBeLessThanOrEqual(MAX_SETS);
    expect(r.additions.find((a) => a.exercise_id === "bench")!.sets).toBe(MAX_SETS);
  });

  it("total for one exercise on a day never exceeds 8 with the routine's own sets in the fresh plan", () => {
    // fresh already accounts for routine sets: its entry is capped at 8 - own sets
    const own = 4;
    const f = fresh([add(WED, "bench", 8 - own, "Chest", true)]);
    const r = reconcilePlan(plan([add(WED, "bench", 1, "Chest", true)]), f, () => false);
    expect(own + r.additions[0].sets).toBeLessThanOrEqual(8);
  });

  it("does not trim a saved twin when the fresh plan needs more", () => {
    const r = reconcilePlan(plan([add(WED, "bench", 4)]), fresh([add(WED, "bench", 6)]), () => false);
    expect(r.additions[0].sets).toBeGreaterThanOrEqual(4);
  });

  it("does not top up a twin already added (done)", () => {
    const saved = plan([add(WED, "bench", 3)]);
    const r = reconcilePlan(saved, fresh([add(WED, "bench", 6)]), () => true);
    expect(r.additions[0].sets).toBe(3);
  });

  it("a swapped twin takes the top-up for the fresh exercise, not a duplicate", () => {
    const swaps = { [swapKey(WED, "bench")]: "dip" };
    const r = reconcilePlan(plan([add(WED, "bench", 2)]), fresh([add(WED, "dip", 5)]), () => false, swaps);
    expect(r.additions.filter((a) => a.date === WED)).toHaveLength(1);
    expect(r.additions[0].sets).toBeLessThanOrEqual(5);
  });

  it("an empty saved plan with a nonsense fresh plan stays within the fresh sets", () => {
    const r = reconcilePlan(plan([]), fresh([add(WED, "bench", 3)]), () => false);
    expect(r.additions.reduce((n, a) => n + a.sets, 0)).toBeLessThanOrEqual(3);
  });

  it("does not mutate its inputs", () => {
    const saved = plan([add(WED, "bench", 2)]);
    const snap = JSON.stringify(saved);
    reconcilePlan(saved, fresh([add(WED, "bench", 6)]), () => false);
    expect(JSON.stringify(saved)).toBe(snap);
  });
});

describe("livePlan drops past and trained days", () => {
  const data = (p: PlanToSave) => ({ plan: { ...p, unmet: [] }, swaps: {}, added: {}, done: [] });
  const prow = (date: string, status: PlannedDayRow["status"]) => ({ date, status, routine_id: null }) as unknown as PlannedDayRow;

  it("drops days before today", () => {
    const r = livePlan(data(plan([add(MON, "a", 2), add(WED, "b", 2)])), WED, [], new Map());
    expect(r!.trainingDays).toEqual([WED]);
  });
  it("drops logged days and done/skipped planned days, keeps planned ones", () => {
    const r = livePlan(data(plan([add(WED, "a", 2), add("2026-10-15", "b", 2), add(FRI, "c", 2)])), MON, [prow("2026-10-15", "skipped"), prow(FRI, "planned")], new Map([[WED, 1]]));
    expect(r!.trainingDays).toEqual([FRI]);
    expect(r!.additions.map((a) => a.exercise_id)).toEqual(["c"]);
  });
  it("null when no plan; keeps today", () => {
    expect(livePlan(undefined, WED, [], new Map())).toBeNull();
    expect(livePlan(data(plan([add(WED, "a", 2)])), WED, [], new Map())!.trainingDays).toEqual([WED]);
  });
});
