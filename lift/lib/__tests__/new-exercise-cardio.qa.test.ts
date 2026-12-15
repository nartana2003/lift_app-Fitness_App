// QA: a custom cardio exercise through its whole life on the device.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { isCardio, resetCustomCardio } from "../cardio";
import { cardioWeek } from "../cardioGoal";
import { parseCardioLog } from "../cardioParse";
import { createCustomExercise, deleteCustomExercise } from "../customExercises";
import { createRoutine, getRoutine } from "../routines";
import { addExercises, finishWorkout, getActive, startWorkout, swapExercise, toggleSetDone } from "../workout";

const make = (name: string, category: "cardio" | "strength" = "cardio") => createCustomExercise({ name, category, muscle_groups: ["Quads"] });

const week = async () => {
  const workouts = await db.workouts.toArray();
  const exercises = await db.workout_exercises.toArray();
  const sets = await db.sets.toArray();
  return cardioWeek(
    workouts.map((w) => ({
      started_at: w.started_at,
      exercises: exercises.filter((e) => e.workout_id === w.id).map((e) => ({ exercise_id: e.exercise_id, sets: sets.filter((s) => s.workout_exercise_id === e.id) })),
    })),
    new Date(0),
    new Date(8_640_000_000_000_000),
  );
};

async function logMinutes(id: string, minutes: string) {
  await startWorkout({});
  await addExercises([id]);
  const w = (await getActive())!;
  const ex = w.exercises[0];
  await db.active.put({ ...w, exercises: [{ ...ex, sets: [{ ...ex.sets[0], duration_sec: Number(minutes) * 60 }] }] });
  await toggleSetDone(ex.id, ex.sets[0].id);
  await finishWorkout();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetCustomCardio([]);
});

describe("straight after Create", () => {
  it("is cardio as soon as createCustomExercise resolves", async () => {
    const ex = await make("Ski Erg");
    expect(isCardio(ex.id)).toBe(true);
  });

  it("starts with one set in a workout and a minutes target in a routine", async () => {
    const ex = await make("Ski Erg");
    await startWorkout({});
    await addExercises([ex.id]);
    expect((await getActive())!.exercises[0].sets).toHaveLength(1);
    const id = await createRoutine({ name: "R", exercises: [{ exercise_id: ex.id }] });
    expect((await getRoutine(typeof id === "string" ? id : (id as { id: string }).id))!.exercises[0]).toMatchObject({ target_sets: 1, target_reps: "20 min" });
  });

  it("counts its logged minutes towards the weekly cardio goal", async () => {
    const ex = await make("Ski Erg");
    await logMinutes(ex.id, "30");
    expect((await week()).minutes).toBe(30);
  });
});

describe("across a reload and other table writes", () => {
  it("is read back when the database reopens", async () => {
    const ex = await make("Ski Erg");
    db.close();
    resetCustomCardio([]);
    await db.open();
    expect(isCardio(ex.id)).toBe(true);
  });

  it("follows bulkPut (sync pull) and clear (account wipe)", async () => {
    const ex = await make("Ski Erg");
    await db.custom_exercises.bulkPut([{ ...ex, category: "strength" }]);
    expect(isCardio(ex.id)).toBe(false);
    await db.custom_exercises.bulkPut([ex]);
    expect(isCardio(ex.id)).toBe(true);
    await db.custom_exercises.clear();
    expect(isCardio(ex.id)).toBe(false);
  });

  it("does not mark an aborted write", async () => {
    await expect(
      db.transaction("rw", db.custom_exercises, async () => {
        await db.custom_exercises.put({ ...(await Promise.resolve({ id: "custom-x", category: "cardio" })) } as never);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(isCardio("custom-x")).toBe(false);
  });
});

describe("deleting the exercise", () => {
  it("keeps the cardio minutes already logged this week", async () => {
    const ex = await make("Ski Erg");
    await logMinutes(ex.id, "30");
    await deleteCustomExercise(ex.id);
    expect((await week()).minutes).toBe(30);
  });
});

describe("swapping a running custom cardio out", () => {
  it("keeps the unticked time", async () => {
    const ex = await make("Ski Erg");
    await startWorkout({});
    await addExercises([ex.id]);
    const w = (await getActive())!;
    const row = w.exercises[0];
    await db.active.put({ ...w, exercises: [{ ...row, sets: [{ ...row.sets[0], duration_sec: 600 }] }] });
    await swapExercise(row.id, "Barbell_Squat");
    const kept = (await getActive())!.exercises.flatMap((e) => (e.exercise_id === ex.id ? e.sets.filter((s) => s.done) : []));
    expect(kept).toHaveLength(1);
  });
});

describe("Quick log without AI, by the exercise's own name", () => {
  it.each(["Ski Erg", "Assault Bike", "Ski Machine", "Cardio Boxing", "Zone 2 Bike"])("finds %s", async (name) => {
    const ex = await make(name);
    const items = parseCardioLog(`${name} 20 min`, (id) => (id === ex.id ? ex.name : undefined));
    expect(items?.[0]?.exercise_id).toBe(ex.id);
  });
});
