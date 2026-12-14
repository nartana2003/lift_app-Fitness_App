// @vitest-environment jsdom
// The live workout's Finish sheet with a cardio stopwatch still running.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { getActive, startStopwatch, startWorkout, toggleSetDone, updateSet } from "@/lib/workout";
import { lastSession } from "@/lib/history";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workout",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/catalogue", () => ({ useCatalogue: () => ({ loading: false, exercises: [], get: () => undefined }) }));
vi.mock("@/components/workout/QuickLog", () => ({ QuickLog: () => null }));
vi.mock("@/components/RestTimer", () => ({ RestTimer: () => null }));
vi.mock("@/components/progress/PhotosTab", () => ({ FinishPhotos: () => null }));
vi.mock("@/components/workout/ExercisePicker", () => ({ ExercisePicker: () => null }));

import WorkoutPage from "@/app/workout/page";

const BIKE = "Recumbent_Bike";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
});

describe("Finish with a running stopwatch", () => {
  it("says the running timer's set is saved, counts it, and saves it", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Squat" }, { exercise_id: BIKE }] });
    const w = (await getActive())!;
    const squat = w.exercises[0];
    await updateSet(squat.id, squat.sets[0].id, { reps: 5, weight: 100 });
    await toggleSetDone(squat.id, squat.sets[0].id);
    const bike = w.exercises[1];
    await startStopwatch(bike.id, bike.sets[0].id, Date.now() - 600_000);

    render(<WorkoutPage />);
    // The cardio card opens on its own while its stopwatch runs.
    expect(await screen.findByRole("button", { name: `Collapse ${BIKE}` })).toBeInTheDocument();
    // Read from the stored start time (a slow machine may be a few seconds past 10:00).
    expect(screen.getByRole("timer")).toHaveTextContent(/^10:0\d$/);

    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(await screen.findByText(/2 completed sets will be saved\. The running timer is stopped and its set saved\. Unticked sets are dropped\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save workout" }));
    await waitFor(async () => expect(await getActive()).toBeUndefined());
    const saved = (await lastSession(BIKE))!.sets;
    expect(saved).toHaveLength(1);
    expect(saved[0].duration_sec).toBeGreaterThanOrEqual(600);
  });

  it("a stopwatch running under 1 s with nothing on its set is not counted", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Squat" }, { exercise_id: BIKE }] });
    const w = (await getActive())!;
    const squat = w.exercises[0];
    await updateSet(squat.id, squat.sets[0].id, { reps: 5, weight: 100 });
    await toggleSetDone(squat.id, squat.sets[0].id);
    const bike = w.exercises[1];
    // Started "just now" (the start lies a little ahead, so it still reads 0:00 when Finish is tapped).
    await startStopwatch(bike.id, bike.sets[0].id, Date.now() + 60_000);
    render(<WorkoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Finish" }));
    const text = await screen.findByText(/completed sets will be saved/);
    expect(text.textContent).toBe("1 completed sets will be saved. Unticked sets are dropped.");
    fireEvent.click(screen.getByRole("button", { name: "Save workout" }));
    await waitFor(async () => expect(await getActive()).toBeUndefined());
    expect(await lastSession(BIKE)).toBeUndefined();
  });

  it("without a stopwatch the sheet reads as before (regression)", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Squat" }] });
    const ex = (await getActive())!.exercises[0];
    await updateSet(ex.id, ex.sets[0].id, { reps: 5, weight: 100 });
    await toggleSetDone(ex.id, ex.sets[0].id);
    render(<WorkoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Finish" }));
    const text = await screen.findByText(/completed sets will be saved/);
    expect(text.textContent).toBe("1 completed sets will be saved. Unticked sets are dropped.");
  });
});
