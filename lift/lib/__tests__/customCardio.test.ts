// The user's own exercise saved as cardio behaves like the catalogue's cardio
// everywhere isCardio is asked without a category: routines, swaps, the weekly
// cardio goal, catch-up, Quick log's no-AI reader. The device keeps the list
// in step with the custom_exercises table (lib/offline/db.ts).
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type CustomExerciseRow } from "../offline/db";
import { cardioIds, CARDIO_IDS, isCardio, markCustomCardio, resetCustomCardio, routineTarget, swapTarget, targetLabel } from "../cardio";
import { cardioWeek } from "../cardioGoal";
import { parseCardioLog } from "../cardioParse";
import { createRoutine, getRoutine, routineExerciseFromLogged } from "../routines";
import { getActive, startWorkout, swapExercise } from "../workout";
import { planCatchUp } from "../catchUp";
import type { Exercise } from "../exercises";

const MINE = "custom-rower";
const LIFT = "custom-lift";
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

const own = (id: string, name: string, category: string, muscles: string[] = ["Quads"]): CustomExerciseRow => ({
  id,
  name,
  muscle_groups: muscles,
  secondary_groups: [],
  equipment: "Machine/Cable",
  category,
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
  custom: true,
});

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetCustomCardio([]);
});
afterEach(() => resetCustomCardio([]));

describe("the device's list of the user's own cardio", () => {
  it("isCardio uses it when no category is given; a given category wins", () => {
    expect(isCardio(MINE)).toBe(false);
    markCustomCardio(MINE, true);
    expect(isCardio(MINE)).toBe(true);
    expect(isCardio(MINE, "strength")).toBe(false);
    expect(cardioIds()).toEqual([...CARDIO_IDS, MINE]);
    markCustomCardio(MINE, false);
    expect(isCardio(MINE)).toBe(false);
    expect(cardioIds()).toEqual([...CARDIO_IDS]);
  });

  it("never makes a built-in cardio or strength (regression)", () => {
    markCustomCardio(BENCH, true);
    expect(isCardio(BENCH)).toBe(false);
    resetCustomCardio(["Recumbent_Bike"]);
    expect(isCardio("Recumbent_Bike")).toBe(true);
  });

  it("follows every write to the table: add, sync pull, change, delete", async () => {
    await db.custom_exercises.put(own(MINE, "My rower", "cardio"));
    expect(isCardio(MINE)).toBe(true);
    await db.custom_exercises.update(MINE, { category: "strength" });
    expect(isCardio(MINE)).toBe(false);
    await db.custom_exercises.put(own(MINE, "My rower", "cardio"));
    expect(isCardio(MINE)).toBe(true);
    await db.custom_exercises.update(MINE, { name: "Rower" });
    expect(isCardio(MINE)).toBe(true);
    await db.custom_exercises.delete(MINE);
    expect(isCardio(MINE)).toBe(false);
    // A sync pull writes rows in bulk.
    await db.custom_exercises.bulkPut([own(MINE, "My rower", "cardio"), own(LIFT, "My lift", "strength")]);
    expect(isCardio(MINE)).toBe(true);
    expect(isCardio(LIFT)).toBe(false);
  });

  it("a write that fails changes nothing", async () => {
    await db.custom_exercises.put(own(MINE, "My rower", "strength"));
    await db
      .transaction("rw", db.custom_exercises, async () => {
        await db.custom_exercises.put(own(MINE, "My rower", "cardio"));
        throw new Error("abort");
      })
      .catch(() => undefined);
    expect(isCardio(MINE)).toBe(false);
  });

  it("two writes in one transaction end as the last one says", async () => {
    await db.transaction("rw", db.custom_exercises, async () => {
      await db.custom_exercises.put(own(MINE, "My rower", "cardio"));
      await db.custom_exercises.update(MINE, { category: "strength" });
      await db.custom_exercises.put(own(LIFT, "My lift", "strength"));
      await db.custom_exercises.put(own(LIFT, "My lift", "cardio"));
    });
    expect(isCardio(MINE)).toBe(false);
    expect(isCardio(LIFT)).toBe(true);
  });

  it("a nested write applies only when the outer transaction commits", async () => {
    await db
      .transaction("rw", db.custom_exercises, async () => {
        await db.transaction("rw", db.custom_exercises, () => db.custom_exercises.put(own(MINE, "My rower", "cardio")));
        expect(isCardio(MINE)).toBe(false);
        throw new Error("outer abort");
      })
      .catch(() => undefined);
    expect(await db.custom_exercises.get(MINE)).toBeUndefined();
    expect(isCardio(MINE)).toBe(false);
    await db.transaction("rw", db.custom_exercises, async () => {
      await db.transaction("rw", db.custom_exercises, () => db.custom_exercises.put(own(MINE, "My rower", "cardio")));
    });
    expect(isCardio(MINE)).toBe(true);
  });

  it("clear() (another account taking the device) empties it", async () => {
    await db.custom_exercises.put(own(MINE, "My rower", "cardio"));
    await db.custom_exercises.clear();
    await vi.waitFor(() => expect(isCardio(MINE)).toBe(false));
  });

  it("follows a write from another tab", async () => {
    // A second connection to the same database stands in for another tab: its writes run no hooks here.
    const other = new Dexie(db.name);
    other.version(db.verno).stores({ custom_exercises: "id, name" });
    await other.table("custom_exercises").put(own(MINE, "My rower", "cardio"));
    await vi.waitFor(() => expect(isCardio(MINE)).toBe(true));
    await other.table("custom_exercises").put(own(MINE, "My rower", "strength"));
    await vi.waitFor(() => expect(isCardio(MINE)).toBe(false));
    other.close();
  });

  it("a failed read when the database opens does not stop it opening", async () => {
    const table = Object.getPrototypeOf(db.custom_exercises) as { toArray: () => Promise<unknown> };
    const spy = vi.spyOn(table, "toArray").mockRejectedValueOnce(new Error("read failed"));
    db.close();
    await expect(db.open()).resolves.toBe(db);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(await db.custom_exercises.count()).toBe(0);
  });

  it("is loaded from the table when the database opens (after a reload)", async () => {
    await db.custom_exercises.bulkPut([own(MINE, "My rower", "cardio"), own(LIFT, "My lift", "strength")]);
    resetCustomCardio([]);
    db.close();
    await db.open();
    expect(isCardio(MINE)).toBe(true);
    expect(isCardio(LIFT)).toBe(false);
  });
});

describe("own cardio in routines and workouts", () => {
  beforeEach(async () => {
    await db.custom_exercises.bulkPut([own(MINE, "My rower", "cardio"), own(LIFT, "My lift", "strength")]);
  });

  it("takes a minutes target, and swaps like built-in cardio", () => {
    expect(routineTarget({ exercise_id: MINE, target_sets: 3, target_reps: "8-12" })).toEqual({ exercise_id: MINE, target_sets: 1, target_reps: "20 min" });
    expect(targetLabel(MINE, 1, "30 min")).toBe("30 min");
    expect(targetLabel(LIFT, 3, "8-12")).toBe("3 x 8-12");
    expect(swapTarget({ exercise_id: MINE, target_sets: 1, target_reps: "30 min" }, BENCH)).toEqual({ exercise_id: BENCH, target_sets: 3, target_reps: "8-12" });
    expect(swapTarget({ exercise_id: BENCH, target_sets: 4, target_reps: "5-8" }, MINE)).toEqual({ exercise_id: MINE, target_sets: 1, target_reps: "20 min" });
    expect(swapTarget({ exercise_id: "Recumbent_Bike", target_sets: 1, target_reps: "35 min" }, MINE)).toEqual({ exercise_id: MINE, target_sets: 1, target_reps: "35 min" });
  });

  it("a routine saves it as minutes, and a strength one as sets x reps (regression)", async () => {
    const id = await createRoutine({ name: "Mix", exercises: [{ exercise_id: MINE, target_sets: 3, target_reps: "25 min" }, { exercise_id: LIFT, target_sets: 3, target_reps: "8-12" }] });
    expect((await getRoutine(id))!.exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([
      [MINE, 1, "25 min"],
      [LIFT, 3, "8-12"],
    ]);
    expect(routineExerciseFromLogged(MINE, [{ is_warmup: false, reps: 0, duration_sec: 1800 }])).toEqual({ exercise_id: MINE, target_sets: 1, target_reps: "30 min" });
  });

  it("starting from a routine gives one empty set with the minutes as its target; a swap to strength drops it", async () => {
    await startWorkout({ exercises: [{ exercise_id: MINE, target_sets: 1, target_reps: "35 min" }] });
    let ex = (await getActive())!.exercises[0];
    expect(ex.sets).toHaveLength(1);
    expect(ex.target_reps).toBe("35 min");
    await swapExercise(ex.id, LIFT);
    ex = (await getActive())!.exercises[0];
    expect(ex.exercise_id).toBe(LIFT);
    expect(ex.target_reps).toBeUndefined();
  });

  it("counts toward the weekly cardio goal, once (never doubled)", () => {
    const at = new Date(2026, 9, 13, 9).toISOString();
    const week = cardioWeek(
      [{ started_at: at, exercises: [{ exercise_id: MINE, sets: [{ duration_sec: 1200, distance_km: 4 }] }, { exercise_id: LIFT, sets: [{ duration_sec: null, distance_km: null }] }] }],
      new Date(2026, 9, 12),
      new Date(2026, 9, 19),
    );
    expect(week).toEqual({ minutes: 20, km: 4 });
  });

  it("keeps the minutes of an own cardio exercise that was deleted, by its logged time", async () => {
    await db.custom_exercises.delete(MINE);
    expect(isCardio(MINE)).toBe(false);
    const at = new Date(2026, 9, 13, 9).toISOString();
    const week = cardioWeek(
      [{ started_at: at, exercises: [{ exercise_id: MINE, sets: [{ duration_sec: 1200, distance_km: 4 }, { duration_sec: null, distance_km: null }] }, { exercise_id: BENCH, sets: [{ duration_sec: 600 }] }] }],
      new Date(2026, 9, 12),
      new Date(2026, 9, 19),
    );
    // A built-in strength exercise never counts (regression).
    expect(week).toEqual({ minutes: 20, km: 4 });
  });

  it("catch-up never adds strength sets to it", () => {
    const cat = JSON.parse(readFileSync(join(__dirname, "../../data/exercises.json"), "utf8")) as Exercise[];
    const mine = { ...own(MINE, "My rower", "cardio", ["Back"]) } as unknown as Exercise;
    const plan = planCatchUp({
      behind: [{ muscle: "Back", remaining: 9 }],
      days: ["2026-12-14", "2026-12-16"],
      planned: [],
      sessionsPerWeek: 2,
      sessionsDone: 0,
      routines: new Map([["r", { name: "Pull", exercises: [{ exercise_id: MINE, target_sets: 1 }] }]]),
      catalogue: [mine, ...cat],
      history: new Map([[MINE, 9]]),
      favorites: [MINE],
    });
    expect(plan.additions.length).toBeGreaterThan(0);
    expect(plan.additions.map((a) => a.exercise_id)).not.toContain(MINE);
  });

  it("Quick log without AI reads it by its name", () => {
    markCustomCardio("custom-ski", true);
    const names: Record<string, string> = { "custom-ski": "Sled drag", Recumbent_Bike: "Recumbent Bike" };
    const items = parseCardioLog("sled drag 20 min 5 km", (id) => names[id])!;
    expect(items.map((i) => i.exercise_id)).toEqual(["custom-ski"]);
    expect(items[0].sets).toMatchObject([{ duration_sec: 1200, distance_km: 5 }]);
    // A strength exercise of the user's is not cardio: the log needs the model.
    expect(parseCardioLog("my lift 20 min", (id) => (id === LIFT ? "My lift" : undefined))).toBeNull();
  });
});
