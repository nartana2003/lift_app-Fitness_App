// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { useEffect, useRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type SetRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { restTimer } from "@/lib/restTimer";
import { ExerciseCard } from "@/components/workout/ExerciseCard";

const EX_ID = "leg-press";

const legPress: Exercise = {
  id: EX_ID,
  name: "Leg Press",
  muscle_groups: ["Quads"],
  secondary_groups: [],
  equipment: "Machine/Cable",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
};

async function seed(daysAgo: number, firstDone = false) {
  const start = new Date(Date.now() - daysAgo * 864e5).toISOString();
  await db.active.put({
    key: "active",
    id: "w-live",
    started_at: new Date().toISOString(),
    routine_id: null,
    name: null,
    exercises: [{ id: "card-1", exercise_id: EX_ID, sets: ["a", "b", "c"].map((id) => ({ id, reps: "", weight: "", is_warmup: false, rir: null, done: firstDone && id === "a" })), target_reps: "8-12" }],
  });
  await db.workouts.put({ id: "w-old", started_at: start, ended_at: start, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we-old", workout_id: "w-old", exercise_id: EX_ID, position: 0 });
  const row = (n: number, reps: number): SetRow => ({ id: `s-old-${n}`, workout_exercise_id: "we-old", set_no: n, reps, weight: 93, is_warmup: false, rir: null, completed_at: start });
  await db.sets.bulkPut([row(1, 8), row(2, 9), row(3, 10)]);
}

function Harness() {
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
  return <div ref={box}>{ex ? <ExerciseCard ex={ex} info={legPress} onPr={() => {}} /> : null}</div>;
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
});

describe("ExerciseCard: time off", () => {
  it("shows why the weight dropped after weeks away", async () => {
    await seed(35);
    render(<Harness />);
    expect(await screen.findByRole("button", { name: /Use suggestion: 3\u00d78 @ 82\.5kg/ })).toBeInTheDocument();
    expect(screen.getByText("Back after 5 weeks. Start at 90%.")).toBeInTheDocument();
  });

  it("keeps only the time-off reason once a set is logged", async () => {
    await seed(35, true);
    render(<Harness />);
    expect(await screen.findByText("Back after 5 weeks. Start at 90%.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
    expect(screen.queryByText(/82\.5kg/)).toBeNull();
  });

  it("keeps only the time-off reason once Use is tapped", async () => {
    await seed(35);
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 3\u00d78 @ 82\.5kg/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull());
    expect(screen.getByText("Back after 5 weeks. Start at 90%.")).toBeInTheDocument();
    expect(screen.queryByText("Suggestion")).toBeNull();
  });

  it("shows no time-off reason after a recent session", async () => {
    await seed(3);
    render(<Harness />);
    expect(await screen.findByRole("button", { name: /suggestion: 3\u00d710 @ 93kg/ })).toBeInTheDocument();
    expect(screen.queryByText(/Back after/)).toBeNull();
  });
});
