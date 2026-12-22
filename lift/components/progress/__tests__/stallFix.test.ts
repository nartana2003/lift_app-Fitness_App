import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import catalogueJson from "@/data/exercises.json";
import type { Exercise } from "@/lib/exercises";
import type { GoalType } from "@/lib/goals";
import { buildContext, ruleFixOf } from "@/lib/ai/plateau-fix";
import { db } from "@/lib/offline/db";
import { FATIGUE_ADVICE } from "@/lib/plateau";
import { createRoutine, deleteRoutine, getRoutine, listRoutines, updateRoutine } from "@/lib/routines";
import { stalledLifts } from "@/lib/summary";
import { APPLIED_KEY, type AppliedFix, type Fix } from "@/components/progress/PlateauCard";
import { UNDO_KEY, applyWithUndo, ruleFixFor, undoApplied, undoable, type AppliedChange } from "@/components/progress/stallFix";

const CATALOGUE = catalogueJson as unknown as Exercise[];
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const PUSHUP = "Pushups";
const now = new Date("2026-12-21T12:00:00Z");
const day = (d: number) => new Date(now.getTime() - d * 864e5).toISOString().slice(0, 10);

const range: Fix = { kind: "rep_range", reason: "r", rep_range: { min: 5, max: 8 }, swap_exercise_id: null, extra_sets: null, deload_percent: null, deload_weight: null, duration_weeks: 4 };
const applied = async () => (await db.meta.get(APPLIED_KEY))?.value as Record<string, { headline: string }> | undefined;
const targetsOf = async (id: string) => (await getRoutine(id))!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps]);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("ruleFixFor gives the same fix as the server's rule", () => {
  // Days ago of each session: stalls of 3, 4 and 6+ weeks.
  const STALLS: Record<number, number[]> = { 3: [38, 31, 24, 17, 10, 3], 4: [45, 38, 31, 24, 17, 10, 3], 6: [59, 52, 45, 38, 31, 24, 17, 10, 3] };
  const cases: [string, number, number[], number, GoalType | null][] = [];
  for (const weeks of [3, 4, 6])
    for (const reps of [[5, 5, 5], [6, 5, 4, 3], [10, 10, 9], [9, 8], [20, 20, 20], [32, 31, 30]])
      for (const [id, weight] of [[BENCH, 80], [PUSHUP, 0]] as const)
        for (const goal of ["strength", "build_muscle", null] as const) cases.push([id, weeks, reps, weight, goal]);

  it.each(cases)("%s, %i weeks, reps %j at %i, goal %s", (id, weeks, reps, weight, goal) => {
    const sessions = STALLS[weeks].map((d) => ({ date: day(d), sets: reps.map((r) => ({ reps: r, weight })) }));
    const [lift] = stalledLifts(
      sessions.map((s, i) => ({ id: String(i), started_at: s.date, ended_at: s.date, notes: null, volume: 0, setCount: 0, exercises: [{ exercise_id: id, sets: s.sets }] })),
      now,
    );
    expect(lift.plateau.weeks).toBeGreaterThanOrEqual(weeks);
    const ctx = buildContext({ exercise_id: id, sessions, equipment: [], goal_type: goal, stall: lift.plateau }, CATALOGUE);
    expect(ruleFixFor(lift, goal, ctx.exercise.equipment)).toEqual(ruleFixOf(ctx));
  });

  it("offers nothing when the effort is rising", () => {
    const plateau = { exerciseId: BENCH, weeks: 2, bestE1rm: 100, lastE1rm: 100, reps: null, sessions: 3, advice: FATIGUE_ADVICE };
    expect(ruleFixFor({ plateau, weight: 80, recent: [{ date: day(3), sets: [{ reps: 8, weight: 80 }] }] }, null, "Barbell")).toBeNull();
  });
});

describe("applyWithUndo and undoApplied", () => {
  const two = async () => [
    await createRoutine({ name: "Push", favorite: false, exercises: [{ exercise_id: BENCH, target_sets: 3, target_reps: "8-12" }, { exercise_id: "Squat", target_sets: 5, target_reps: "5" }] }),
    await createRoutine({ name: "Upper", favorite: false, exercises: [{ exercise_id: BENCH, target_sets: 4, target_reps: "10" }] }),
  ];

  it("changes every routine with the lift, queues it for sync, and undo puts all of it back", async () => {
    const [push, upper] = await two();
    const legs = await createRoutine({ name: "Legs", favorite: false, exercises: [{ exercise_id: "Squat" }] });
    const before = [await targetsOf(push), await targetsOf(upper)];
    await db.outbox.clear();

    const c = await applyWithUndo(BENCH, range, "Work in 5-8 reps", now);
    expect(c.routines.map((r) => r.name).sort()).toEqual(["Push", "Upper"]);
    expect(await targetsOf(push)).toEqual([[BENCH, 3, "5-8"], ["Squat", 5, "5"]]);
    expect(await targetsOf(upper)).toEqual([[BENCH, 4, "5-8"]]);
    expect((await applied())![BENCH].headline).toBe("Work in 5-8 reps");
    // Stars are the user's: changing reps does not add any.
    expect(await db.meta.get("favorites")).toBeUndefined();

    await undoApplied(c);
    expect([await targetsOf(push), await targetsOf(upper)]).toEqual(before);
    expect(await applied()).toEqual({});

    // The queue, sent in order, leaves the server with exactly the local rows.
    const server = new Map<string, unknown>();
    const items = (await db.outbox.toArray()).filter((i) => i.table === "routine_exercises");
    for (const i of items) if (i.op === "upsert") server.set(i.row.id as string, i.row); else server.delete(i.row.id as string);
    const local = (await db.routine_exercises.toArray()).filter((e) => e.routine_id !== legs);
    expect([...server.keys()].sort()).toEqual(local.map((e) => e.id).sort());
    expect(items.some((i) => i.row.routine_id === legs)).toBe(false);
  });

  it("a lift that sync left in twice is uploaded once, on apply and on undo", async () => {
    const id = await createRoutine({ name: "Push", favorite: false, exercises: [{ exercise_id: BENCH, target_sets: 3, target_reps: "8-12" }, { exercise_id: "Squat", target_sets: 5, target_reps: "5" }] });
    const rows = await db.routine_exercises.toArray();
    await db.routine_exercises.bulkPut(rows.map((r) => ({ ...r, id: `${r.id}-copy`, position: r.position + 2, target_sets: 9 })));
    expect(await targetsOf(id)).toHaveLength(4);
    const uploads = async () => (await db.outbox.toArray()).filter((i) => i.table === "routine_exercises" && i.op === "upsert").map((i) => [i.row.exercise_id, i.row.target_sets, i.row.target_reps]);

    await db.outbox.clear();
    const c = await applyWithUndo(BENCH, range, "h", now);
    expect(await uploads()).toEqual([[BENCH, 3, "5-8"], ["Squat", 5, "5"]]);
    // The duplicates go from the server too.
    expect((await db.outbox.toArray()).filter((i) => i.table === "routine_exercises" && i.op === "delete")).toHaveLength(4);

    await db.outbox.clear();
    await undoApplied(c);
    expect(await uploads()).toEqual([[BENCH, 3, "8-12"], ["Squat", 5, "5"]]);
    expect(await targetsOf(id)).toEqual([[BENCH, 3, "8-12"], ["Squat", 5, "5"]]);
  });

  it("stores the change for a later undo, and drops it once undone", async () => {
    const [push, upper] = await two();
    const c = await applyWithUndo(BENCH, range, "h", now);
    const kept = async () => ((await db.meta.get(UNDO_KEY))?.value as Record<string, AppliedChange>)[BENCH];
    const state = async () => [(await db.meta.get(APPLIED_KEY))!.value as Record<string, AppliedFix>, await listRoutines()] as const;
    const later = (days: number) => new Date(now.getTime() + days * 864e5);
    expect(await kept()).toEqual(c);
    expect(undoable(await kept(), ...(await state()), later(1))).toEqual(c);
    expect(undoable(undefined, ...(await state()), now)).toBeNull();
    // Over after its 4 weeks: a new fix may be offered then.
    expect(undoable(c, ...(await state()), later(29))).toBeNull();

    // Only the routines that still have the applied targets.
    await updateRoutine(upper, { exercises: [{ exercise_id: BENCH, target_sets: 6, target_reps: "3" }] });
    expect(undoable(c, ...(await state()), now)!.routines.map((r) => r.id)).toEqual([push]);
    await deleteRoutine(push);
    expect(undoable(c, ...(await state()), now)).toBeNull();

    await undoApplied(c);
    expect(await kept()).toBeUndefined();
  });

  it("a newer fix takes the undo over, and a lighter week can be undone while it runs", async () => {
    await two();
    const old = await applyWithUndo(BENCH, range, "h", now);
    const deload: Fix = { ...range, kind: "deload", rep_range: null, deload_percent: 60, deload_weight: 47.5, duration_weeks: 1 };
    const c = await applyWithUndo(BENCH, deload, "lighter", new Date(now.getTime() + 1000));
    const map = (await db.meta.get(APPLIED_KEY))!.value as Record<string, AppliedFix>;
    expect(undoable(old, map, await listRoutines(), now)).toBeNull();
    // `now` can be when the page was opened, before the change.
    expect(undoable(c, map, [], now)).toEqual(c);
    expect(undoable(c, map, [], new Date(now.getTime() + 8 * 864e5))).toBeNull();
  });

  it("keeps edits made since: only the lift's applied targets go back", async () => {
    const [push, upper] = await two();
    const c = await applyWithUndo(BENCH, range, "h", now);
    await updateRoutine(push, { exercises: [{ exercise_id: "Curl", target_sets: 2, target_reps: "12" }, { exercise_id: BENCH, target_sets: 3, target_reps: "5-8" }] });
    await updateRoutine(upper, { exercises: [{ exercise_id: BENCH, target_sets: 6, target_reps: "3" }] });
    await undoApplied(c);
    expect(await targetsOf(push)).toEqual([["Curl", 2, "12"], [BENCH, 3, "8-12"]]);
    expect(await targetsOf(upper)).toEqual([[BENCH, 6, "3"]]);
  });

  it("leaves a deleted routine deleted, keeps the stars, and restores the fix before this one", async () => {
    const [push, upper] = await two();
    await db.meta.put({ key: "favorites", value: ["Squat"] });
    await applyWithUndo(BENCH, { ...range, kind: "extra_set", rep_range: null, extra_sets: 1 }, "old", new Date(now.getTime() - 1e9));
    const c = await applyWithUndo(BENCH, range, "new", now);
    await deleteRoutine(upper);
    await undoApplied(c);
    expect(await getRoutine(upper)).toBeUndefined();
    expect(await targetsOf(push)).toEqual([[BENCH, 4, "8-12"], ["Squat", 5, "5"]]);
    expect((await applied())![BENCH].headline).toBe("old");
    expect((await db.meta.get("favorites"))!.value).toEqual(["Squat"]);
  });

  it("does not touch a newer fix, and a lighter week changes no routine", async () => {
    const [push] = await two();
    const deload: Fix = { ...range, kind: "deload", rep_range: null, deload_percent: 60, deload_weight: 47.5, duration_weeks: 1 };
    const c = await applyWithUndo(BENCH, deload, "lighter", now);
    expect(c.routines).toEqual([]);
    expect(await targetsOf(push)).toEqual([[BENCH, 3, "8-12"], ["Squat", 5, "5"]]);
    await applyWithUndo(BENCH, range, "newer", new Date(now.getTime() + 1000));
    await undoApplied(c);
    expect((await applied())![BENCH].headline).toBe("newer");
  });
});
