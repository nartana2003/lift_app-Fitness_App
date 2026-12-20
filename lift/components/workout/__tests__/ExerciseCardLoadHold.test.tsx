// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useRef } from "react";
import { render, screen } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type SetRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { restTimer } from "@/lib/restTimer";
import type { MuscleLoad } from "@/lib/trainingLoad";
import { ExerciseCard } from "@/components/workout/ExerciseCard";

const LAST_START = new Date(Date.now() - 3 * 864e5).toISOString();
const EX_ID = "bench";

const bench: Exercise = {
  id: EX_ID,
  name: "Bench Press",
  muscle_groups: ["Chest"],
  secondary_groups: [],
  equipment: "Barbell",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
};

async function seed(reps: number, firstDone = false) {
  await db.active.put({
    key: "active",
    id: "w-live",
    started_at: new Date().toISOString(),
    routine_id: null,
    name: null,
    exercises: [{ id: "card-1", exercise_id: EX_ID, sets: ["a", "b", "c"].map((id) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: firstDone && id === "a" })), target_reps: "8-12" }],
  });
  await db.workouts.put({ id: "w-old", started_at: LAST_START, ended_at: LAST_START, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we-old", workout_id: "w-old", exercise_id: EX_ID, position: 0 });
  const row = (n: number): SetRow => ({ id: `s-old-${n}`, workout_exercise_id: "we-old", set_no: n, reps, weight: 60, is_warmup: false, rir: null, completed_at: LAST_START });
  await db.sets.bulkPut([row(1), row(2), row(3)]);
}

function Harness({ load }: { load?: MuscleLoad }) {
  const w = useLiveQuery(() => db.active.get("active"), []);
  const ex = w?.exercises[0];
  const box = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    const btn = box.current?.querySelector<HTMLButtonElement>("button[aria-expanded='false']");
    if (!opened.current && btn) {
      opened.current = true;
      btn.click();
    }
  });
  return <div ref={box}>{ex ? <ExerciseCard ex={ex} info={bench} onPr={() => {}} load={load} /> : null}</div>;
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
  vi.unstubAllGlobals();
});

describe("ExerciseCard: training-load hold", () => {
  it("holds the weight and says why when the muscle has a busy week", async () => {
    await seed(12);
    render(<Harness load={{ Chest: { thisWeek: 9, baseline: 4 } }} />);
    expect(await screen.findByRole("button", { name: /Repeat last session: 3\u00d712 @ 60kg/ })).toBeInTheDocument();
    expect(screen.getByText(/High chest volume this week\. Hold at 60\./)).toBeInTheDocument();
  });

  it("keeps only the reason once a set is logged", async () => {
    await seed(12, true);
    render(<Harness load={{ Chest: { thisWeek: 9, baseline: 4 } }} />);
    expect(await screen.findByText("High chest volume this week. Hold at 60.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Repeat last session/ })).toBeNull();
    expect(screen.queryByText(/Repeat last session/)).toBeNull();
  });

  it("raises the weight as usual without a busy week", async () => {
    await seed(12);
    render(<Harness load={{ Chest: { thisWeek: 5, baseline: 4 } }} />);
    expect(await screen.findByRole("button", { name: /Use suggestion: 3\u00d78 @ 62\.5kg/ })).toBeInTheDocument();
    expect(screen.queryByText(/High chest volume/)).toBeNull();
  });

  it("raises the weight as usual when the load is not known", async () => {
    await seed(12);
    render(<Harness />);
    expect(await screen.findByRole("button", { name: /Use suggestion: 3\u00d78 @ 62\.5kg/ })).toBeInTheDocument();
  });
});
