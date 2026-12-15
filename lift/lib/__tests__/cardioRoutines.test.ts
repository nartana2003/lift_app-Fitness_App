// Routines keep a cardio exercise's target as minutes ("20 min", one set), not sets x reps.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { db, type ActiveSet } from "../offline/db";
import { isCardio, cardioMinutes, minutesOf, minutesText, routineTarget, swapTarget, targetLabel } from "../cardio";
import { applyChanges } from "../coachApply";
import { applyFixToRoutine } from "../../components/progress/PlateauCard";
import { createRoutine, getRoutine, routineExerciseFromLogged, routineExercisesFromActive, updateRoutine } from "../routines";
import { getActive, startWorkout, swapExercise } from "../workout";
import { parseBackup, exportBackup } from "../dataExport";
import { buildDayRoutines } from "../coachBuild";
import { proposeChanges, type Change, type OptimiseInput } from "../coachOptimise";
import { planCatchUp } from "../catchUp";
import { changeDetail } from "../../components/coach/OptimiseSplit";
import { validateInput } from "../ai/optimise-split";
import { buildContext, parseResponse } from "../ai/generate-routines";
import { indexCatalogue, parseResponse as parseSocial, ruleImport, type SocialImportInput } from "../ai/social-import";
import { MUSCLE_GROUPS } from "../muscles";
import type { Exercise } from "../exercises";

const BIKE = "Recumbent_Bike";
const RUN = "Running_Treadmill";
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

const CAT = JSON.parse(readFileSync(join(__dirname, "../../data/exercises.json"), "utf8")) as Exercise[];
const BY_ID = new Map(CAT.map((e) => [e.id, e]));
const pick = (...list: string[]) => list.map((id) => BY_ID.get(id)!);

const targets = async (routineId: string) =>
  (await getRoutine(routineId))!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps]);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("cardio target helpers", () => {
  it("reads minutes and nothing else", () => {
    expect(minutesOf("20 min")).toBe(20);
    expect(minutesOf("35min")).toBe(35);
    expect(minutesOf(" 45 Minutes ")).toBe(45);
    expect(minutesOf("600s")).toBe(10);
    expect(minutesOf("9999s")).toBe(167);
    for (const v of ["8-12", "10", "45s", "0 min", " min", "", null, undefined]) expect(minutesOf(v)).toBeNull();
  });

  it("defaults to 20 min and stays within 1 to 999", () => {
    expect(cardioMinutes("8-12")).toBe(20);
    expect(cardioMinutes(undefined)).toBe(20);
    expect(minutesText(0.2)).toBe("1 min");
    expect(minutesText(5000)).toBe("999 min");
  });

  it("gives cardio one set of minutes and leaves strength alone", () => {
    expect(routineTarget({ exercise_id: BIKE, target_sets: 3, target_reps: "8-12" })).toEqual({ exercise_id: BIKE, target_sets: 1, target_reps: "20 min" });
    expect(routineTarget({ exercise_id: BIKE })).toEqual({ exercise_id: BIKE, target_sets: 1, target_reps: "20 min" });
    const bench = { exercise_id: BENCH, target_sets: 4, target_reps: "45s" };
    expect(routineTarget(bench)).toBe(bench);
    expect(routineTarget({ exercise_id: BENCH })).toEqual({ exercise_id: BENCH });
    // Strength reps are free text: a timed hold typed as minutes stays.
    const hold = { exercise_id: "Plank", target_sets: 3, target_reps: "2 min" };
    expect(routineTarget(hold)).toBe(hold);
  });

  it("swaps keep the target within a kind and reset it across kinds", () => {
    const bike = { exercise_id: BIKE, target_sets: 1, target_reps: "35 min" };
    const bench = { exercise_id: BENCH, target_sets: 4, target_reps: "5-8" };
    expect(swapTarget(bike, RUN)).toEqual({ exercise_id: RUN, target_sets: 1, target_reps: "35 min" });
    expect(swapTarget(bike, BENCH)).toEqual({ exercise_id: BENCH, target_sets: 3, target_reps: "8-12" });
    expect(swapTarget(bench, RUN)).toEqual({ exercise_id: RUN, target_sets: 1, target_reps: "20 min" });
    expect(swapTarget(bench, "Pushups")).toEqual({ exercise_id: "Pushups", target_sets: 4, target_reps: "5-8" });
  });

  it("a plateau or coach swap away from cardio gets sets and reps", async () => {
    const bike = { exercise_id: BIKE, target_sets: 1, target_reps: "35 min" };
    const fix = { kind: "swap", swap_exercise_id: BENCH } as unknown as Parameters<typeof applyFixToRoutine>[2];
    expect(applyFixToRoutine([bike], BIKE, fix)).toEqual([{ exercise_id: BENCH, target_sets: 3, target_reps: "8-12" }]);

    const id = await createRoutine({ name: "Ride", exercises: [bike] });
    const change = { id: "s", kind: "swap_exercise", muscle: "Quads", dayId: "d", routineId: id, exerciseId: BENCH, replaceExerciseId: BIKE, sets: null, reps: null, why: "", evidenceIds: [] };
    await applyChanges([change as Parameters<typeof applyChanges>[0][number]]);
    expect(await targets(id)).toEqual([[BENCH, 3, "8-12"]]);
  });

  it("labels a target for display", () => {
    expect(targetLabel(BIKE, 3, "8-12")).toBe("20 min");
    expect(targetLabel(BIKE, 1, "35 min")).toBe("35 min");
    expect(targetLabel(BENCH, 3, "8-12")).toBe("3 x 8-12");
  });
});

describe("saving routines", () => {
  it("stores minutes for cardio and sets x reps for strength, on create and update", async () => {
    const id = await createRoutine({ name: "Mix", exercises: [{ exercise_id: BIKE, target_sets: 3, target_reps: "8-12" }, { exercise_id: BENCH, target_sets: 3, target_reps: "8-12" }] });
    expect(await targets(id)).toEqual([[BIKE, 1, "20 min"], [BENCH, 3, "8-12"]]);
    await updateRoutine(id, { exercises: [{ exercise_id: BIKE, target_reps: "40 min" }] });
    expect(await targets(id)).toEqual([[BIKE, 1, "40 min"]]);
  });

  it("survives export and import unchanged", async () => {
    await createRoutine({ name: "Ride", exercises: [{ exercise_id: BIKE, target_reps: "25 min" }] });
    const r = parseBackup(JSON.stringify(await exportBackup()));
    expect(r.ok && r.backup.tables.routine_exercises[0]).toMatchObject({ target_sets: 1, target_reps: "25 min" });
  });

  it("uses the minutes done when saving a finished workout", () => {
    const sets = [
      { is_warmup: true, reps: 0, duration_sec: 600 },
      { is_warmup: false, reps: 0, duration_sec: 900 },
      { is_warmup: false, reps: 0, duration_sec: 630 },
    ];
    expect(routineExerciseFromLogged(BIKE, sets)).toEqual({ exercise_id: BIKE, target_sets: 1, target_reps: "26 min" });
    // Distance only (or older kg x reps cardio): the default.
    expect(routineExerciseFromLogged(BIKE, [{ is_warmup: false, reps: 10 }]).target_reps).toBe("20 min");
    expect(routineExerciseFromLogged(BENCH, [{ is_warmup: false, reps: 8 }, { is_warmup: false, reps: 10 }])).toEqual({ exercise_id: BENCH, target_sets: 2, target_reps: "8-10" });
  });

  it("counts ticked time and a running stopwatch from the live workout, not unticked time", () => {
    const set = (over: Partial<ActiveSet>): ActiveSet => ({ id: "s", reps: "", weight: "", is_warmup: false, rir: null, done: false, ...over });
    const of = (sets: ActiveSet[], target_reps?: string) =>
      routineExercisesFromActive({ exercises: [{ id: "c", exercise_id: BIKE, sets, target_reps }] }, 1_000_000)[0];
    expect(of([set({ done: true, duration_sec: 600 }), set({ timer_from: 1_000_000 - 300_000 }), set({ duration_sec: 3000 })])).toEqual({ exercise_id: BIKE, target_sets: 1, target_reps: "15 min" });
    expect(of([set({ done: true, duration_sec: "" })]).target_reps).toBe("20 min");
    expect(of([set({})], "30 min").target_reps).toBe("30 min");
  });
});

describe("starting and swapping", () => {
  it("starts one empty row carrying the minutes as its target, also for older 3 x 8-12 entries", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE, target_sets: 1, target_reps: "35 min" }, { exercise_id: RUN, target_sets: 3, target_reps: "8-12" }] });
    const [a, b] = (await getActive())!.exercises;
    expect([a.sets.length, a.target_reps, b.sets.length, b.target_reps]).toEqual([1, "35 min", 1, "20 min"]);
    expect(a.sets[0].duration_sec).toBeUndefined();
    expect(a.sets[0].done).toBe(false);
  });

  it("keeps the target on a swap of the same kind only", async () => {
    await startWorkout({ exercises: [{ exercise_id: BIKE, target_reps: "35 min" }, { exercise_id: BENCH, target_sets: 2, target_reps: "5-8" }] });
    const ex = async (i: number) => (await getActive())!.exercises[i];
    await swapExercise((await ex(0)).id, RUN);
    expect((await ex(0)).target_reps).toBe("35 min");
    await swapExercise((await ex(0)).id, "Barbell_Squat");
    expect((await ex(0)).target_reps).toBeUndefined();
    await swapExercise((await ex(1)).id, "Barbell_Squat");
    expect((await ex(1)).target_reps).toBe("5-8");
    await swapExercise((await ex(1)).id, BIKE);
    expect((await ex(1)).target_reps).toBeUndefined();
  });
});

describe("coach plans", () => {
  it("builds a cardio pick as minutes", () => {
    const plan = buildDayRoutines({
      split: { days: [{ name: "Legs", muscles: ["Quads"] }] },
      pool: { Quads: pick(BIKE) },
      catalogue: CAT,
      equipment: [],
      limitations: [],
      dislikedIds: [],
      goalType: "build_muscle",
    } as unknown as Parameters<typeof buildDayRoutines>[0]);
    expect(plan[0].items.find((i) => i.exercise_id === BIKE)).toMatchObject({ target_sets: 1, target_reps: "20 min" });
  });

  const optimise = (exercises: { exercise_id: string; target_sets: number; target_reps: string }[], catalogue: Exercise[]): OptimiseInput => ({
    goals: { goalType: "build_muscle", experience: "intermediate", sessionsPerWeek: 1, focusMuscles: ["Quads"], priorities: { Quads: "high" }, targets: {} },
    split: { name: "S", days: [{ id: "legs", name: "Legs", muscles: ["Quads"] }] },
    routines: [{ id: "r", name: "Legs", split_day_id: "legs", exercises }],
    catalogue,
    equipment: [],
  });

  it("never proposes another set of cardio", () => {
    const bike = { exercise_id: BIKE, target_sets: 1, target_reps: "20 min" };
    const squat = { exercise_id: "Barbell_Squat", target_sets: 3, target_reps: "8-12" };
    const { changes } = proposeChanges(optimise([bike, squat], pick(BIKE, "Barbell_Squat")));
    expect(changes.filter((c) => c.kind === "more_sets").map((c) => c.exerciseId)).toEqual(["Barbell_Squat"]);
  });

  it("proposes an added cardio exercise as minutes", () => {
    const { changes } = proposeChanges(optimise([], pick(BIKE)));
    expect(changes.find((c) => c.kind === "add_exercise")).toMatchObject({ exerciseId: BIKE, sets: 1, reps: "20 min" });
  });

  it("the optimise route accepts a minutes target and still rejects other text", () => {
    const body = (target_reps: string) => ({
      goals: { goalType: "strength", experience: "beginner", sessionsPerWeek: 2 },
      split: { days: [{ id: "legs", name: "Legs", muscles: ["Quads"] }] },
      routines: [{ id: "r", split_day_id: "legs", exercises: [{ exercise_id: BIKE, target_sets: 1, target_reps }] }],
    });
    expect(validateInput(body("20 min"), BY_ID).ok).toBe(true);
    expect(validateInput(body("8-12"), BY_ID).ok).toBe(true);
    for (const bad of ["20 mins please", "1000 min", "</x> min"]) expect(validateInput(body(bad), BY_ID).ok, bad).toBe(false);
  });
});

describe("generated plans", () => {
  const plan = (reps: unknown) => {
    const split = { name: "S", days: [{ name: "Legs", muscles: MUSCLE_GROUPS.filter((m) => m === "Quads") }] };
    const ctx = buildContext({ split, equipment: [], history: [] }, pick(BIKE));
    return parseResponse({ days: [{ exercises: [{ exercise_id: BIKE, sets: 3, reps }], note: "" }] }, ctx)!.days[0].exercises;
  };

  it("keeps the model's minutes, else 20", () => {
    expect(plan("30 min")).toEqual([{ exercise_id: BIKE, target_sets: 1, target_reps: "30 min" }]);
    expect(plan("8-12")[0].target_reps).toBe("20 min");
    expect(plan(12)[0].target_reps).toBe("20 min");
  });

  it("tops a day up with cardio as minutes", () => {
    const ctx = buildContext({ split: { name: "S", days: [{ name: "Legs", muscles: ["Quads"] }] }, equipment: [], history: [] }, pick(BIKE));
    expect(parseResponse({ days: [] }, ctx)!.days[0].exercises).toEqual([{ exercise_id: BIKE, target_sets: 1, target_reps: "20 min" }]);
  });
});

describe("imported workouts", () => {
  const IDX = indexCatalogue(pick(BIKE, BENCH));
  const post = (caption: string): SocialImportInput => ({ platform: "tiktok", title: "Session", caption, notes: "" });

  it("reads minutes written next to a cardio exercise", () => {
    const r = ruleImport(post("Recumbent Bike 15 minutes\nBarbell Bench Press - Medium Grip 3x8"), IDX);
    expect(r.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([[BIKE, 1, "15 min"], [BENCH, 3, "8"]]);
    expect(ruleImport(post("Recumbent Bike"), IDX).exercises[0].target_reps).toBe("20 min");
  });

  it("keeps the model's minutes for cardio, by id or by name", () => {
    const item = (exercise_id: string, reps: unknown) => ({ exercise_id, name: "Recumbent Bike", muscle_groups: [], equipment: "Other", sets: 1, reps });
    const one = (it: unknown) => parseSocial({ name: "N", note: "", exercises: [it] }, post(""), IDX)!.exercises[0];
    expect(one(item(BIKE, "25 min")).target_reps).toBe("25 min");
    expect(one(item("", "600s")).target_reps).toBe("10 min");
    // A bare number for cardio is minutes, as text or number.
    expect(one(item(BIKE, "30")).target_reps).toBe("30 min");
    expect(one(item(BIKE, 7)).target_reps).toBe("7 min");
    for (const reps of ["8-12", "0", null]) expect(one(item(BIKE, reps)).target_reps).toBe("20 min");
  });

  it("does not count a right cardio answer as adjusted", () => {
    const item = { exercise_id: BIKE, name: "Recumbent Bike", muscle_groups: [], equipment: "Other", sets: 1, reps: "25 min" };
    const run = (p: object) => parseSocial({ name: "N", note: "", exercises: [{ ...item, ...p }] }, post(""), IDX)!.adjusted;
    expect(run({})).toBe(0);
    expect(run({ sets: 3 })).toBe(1);
    expect(run({ exercise_id: "nope" })).toBe(1);
  });
});

describe("catch-up", () => {
  it("never adds sets to cardio, even when a routine or history has it", () => {
    const plan = planCatchUp({
      behind: [{ muscle: "Quads", remaining: 9 }],
      days: ["2026-12-14", "2026-12-16"],
      planned: [],
      sessionsPerWeek: 2,
      sessionsDone: 0,
      routines: new Map([["r", { name: "Legs", exercises: [{ exercise_id: BIKE, target_sets: 1 }] }]]),
      catalogue: CAT,
      history: new Map([[BIKE, 9]]),
      favorites: [BIKE],
    });
    expect(BY_ID.get(BIKE)!.muscle_groups).toContain("Quads");
    expect(plan.additions.length).toBeGreaterThan(0);
    expect(plan.additions.filter((a) => isCardio(a.exercise_id))).toEqual([]);
  });
});

describe("optimise change detail", () => {
  const swap = (replaceExerciseId: string, exerciseId: string) =>
    changeDetail({ kind: "swap_exercise", replaceExerciseId, exerciseId } as Change, "Legs");

  it("says same sets and reps only within one kind", () => {
    expect(swap(BENCH, "Pushups")).toBe("Legs · same sets and reps");
    expect(swap(BIKE, RUN)).toBe("Legs · same sets and reps");
    expect(swap(BIKE, BENCH)).toBe("Legs · 3 x 8-12");
    expect(swap(BENCH, BIKE)).toBe("Legs · 20 min");
  });
});
