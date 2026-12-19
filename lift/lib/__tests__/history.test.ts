import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, type SetRow, type WorkoutRow } from "../offline/db";
import { allWorkouts, workoutDetail, workoutsBetween, type WorkoutDetail } from "../history";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const wk = (id: string, started_at: string, ended = true): WorkoutRow => ({
  id,
  started_at,
  ended_at: ended ? started_at.replace("T10", "T11") : null,
  notes: null,
  routine_id: null,
});
const set = (id: string, we: string, set_no: number, reps: number, weight: number, is_warmup = false): SetRow => ({
  id,
  workout_exercise_id: we,
  set_no,
  reps,
  weight,
  is_warmup,
  rir: null,
  completed_at: "2026-10-01T10:00:00.000Z",
});

/** The previous implementation, one query per exercise: the output must match it exactly. */
async function reference(w: WorkoutRow): Promise<WorkoutDetail> {
  const wes = (await db.workout_exercises.where("workout_id").equals(w.id).toArray()).sort((a, b) => a.position - b.position);
  let volume = 0;
  let setCount = 0;
  const exercises = [];
  for (const we of wes) {
    const sets = (await db.sets.where("workout_exercise_id").equals(we.id).toArray()).sort((a, b) => a.set_no - b.set_no);
    for (const s of sets) {
      if (s.is_warmup) continue;
      volume += s.reps * s.weight;
      setCount++;
    }
    exercises.push({ ...we, sets });
  }
  return { ...w, exercises, volume, setCount };
}

async function seed() {
  await db.workouts.bulkPut([
    wk("w1", "2026-10-01T10:00:00.000Z"),
    wk("w2", "2026-10-03T10:00:00.000Z"),
    wk("w3", "2026-10-05T10:00:00.000Z"),
    wk("open", "2026-10-06T10:00:00.000Z", false),
    wk("empty", "2026-10-07T10:00:00.000Z"),
  ]);
  await db.workout_exercises.bulkPut([
    // Inserted out of position order on purpose.
    { id: "e2", workout_id: "w1", exercise_id: "squat", position: 1 },
    { id: "e1", workout_id: "w1", exercise_id: "bench", position: 0 },
    { id: "e3", workout_id: "w2", exercise_id: "bench", position: 0 },
    { id: "e4", workout_id: "w3", exercise_id: "row", position: 0 },
    { id: "e5", workout_id: "w3", exercise_id: "bench", position: 1 },
    { id: "e6", workout_id: "open", exercise_id: "bench", position: 0 },
  ]);
  await db.sets.bulkPut([
    set("s3", "e1", 3, 5, 100),
    set("s1", "e1", 1, 10, 40, true), // warm-up: kept in sets, left out of volume and count
    set("s2", "e1", 2, 8, 80),
    set("s4", "e2", 1, 5, 120),
    set("s5", "e3", 1, 6, 82.5),
    set("s6", "e4", 1, 12, 60),
    set("s7", "e6", 1, 1, 1),
  ]);
}

describe("workoutsBetween and allWorkouts", () => {
  it("returns exactly what the per-exercise implementation returned", async () => {
    await seed();
    const all = await allWorkouts();
    expect(all.map((w) => w.id)).toEqual(["empty", "w3", "w2", "w1"]);
    for (const w of all) expect(w).toEqual(await reference(w));
  });

  it("keeps the volume and set count rules (warm-ups excluded)", async () => {
    await seed();
    const w1 = (await allWorkouts()).find((w) => w.id === "w1")!;
    expect(w1.volume).toBe(8 * 80 + 5 * 100 + 5 * 120);
    expect(w1.setCount).toBe(3);
    expect(w1.exercises.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(w1.exercises[0].sets.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("gives a workout with no exercises zero volume and no exercises", async () => {
    await seed();
    expect((await allWorkouts()).find((w) => w.id === "empty")).toMatchObject({ exercises: [], volume: 0, setCount: 0 });
  });

  it("skips unfinished workouts and respects the date range", async () => {
    await seed();
    const ws = await workoutsBetween(new Date("2026-10-02T00:00:00.000Z"), new Date("2026-10-06T00:00:00.000Z"));
    expect(ws.map((w) => w.id)).toEqual(["w3", "w2"]);
    expect(await workoutsBetween(new Date("2020-01-01"), new Date("2020-02-01"))).toEqual([]);
  });

  it("reads exercises and sets in bulk, not once per exercise", async () => {
    await seed();
    const weQueries = vi.spyOn(db.workout_exercises, "where");
    const setQueries = vi.spyOn(db.sets, "where");
    await allWorkouts();
    expect(weQueries).toHaveBeenCalledTimes(1);
    expect(setQueries).toHaveBeenCalledTimes(1);
    weQueries.mockRestore();
    setQueries.mockRestore();
  });
});

describe("workoutDetail", () => {
  it("matches the per-exercise implementation for a single workout", async () => {
    await seed();
    const w = (await db.workouts.get("w3"))!;
    expect(await workoutDetail(w)).toEqual(await reference(w));
  });
});
