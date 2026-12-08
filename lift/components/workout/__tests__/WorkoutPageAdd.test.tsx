// @vitest-environment jsdom
// The live workout: a card added on this screen starts open; cards already there when it loaded stay collapsed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { startWorkout } from "@/lib/workout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workout",
  useSearchParams: () => new URLSearchParams(),
}));
// No catalogue fetch: card names fall back to the exercise id.
vi.mock("@/lib/catalogue", () => ({ useCatalogue: () => ({ loading: false, exercises: [], get: () => undefined }) }));
vi.mock("@/components/workout/QuickLog", () => ({ QuickLog: () => null }));
vi.mock("@/components/RestTimer", () => ({ RestTimer: () => null }));
vi.mock("@/components/progress/PhotosTab", () => ({ FinishPhotos: () => null }));
// The picker adds what its buttons say: one exercise, or two at once (multi-select).
vi.mock("@/components/workout/ExercisePicker", () => ({
  ExercisePicker: ({ onAdd }: { onAdd: (ids: string[]) => void }) => (
    <div>
      <button onClick={() => onAdd(["Squat"])}>Pick Squat</button>
      <button onClick={() => onAdd(["Row", "Curl"])}>Pick Row and Curl</button>
    </div>
  ),
}));

import WorkoutPage from "@/app/workout/page";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
});

const add = async (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "+ Add exercise" }));
  fireEvent.click(await screen.findByRole("button", { name: label }));
};

describe("Live workout: just-added cards start open", () => {
  it("keeps routine cards collapsed on load and opens each card added here, keeping earlier choices", async () => {
    await startWorkout({ routineId: "r1", name: "Push", exercises: [{ exercise_id: "Bench" }] });
    render(<WorkoutPage />);
    expect(await screen.findByRole("button", { name: "Expand Bench" })).toHaveAttribute("aria-expanded", "false");

    await add("Pick Squat");
    expect(await screen.findByRole("button", { name: "Collapse Squat" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Expand Bench" })).toBeInTheDocument();

    // The user folds the new card; adding the next one does not reopen it.
    fireEvent.click(screen.getByRole("button", { name: "Collapse Squat" }));
    await add("Pick Row and Curl");
    expect(await screen.findByRole("button", { name: "Collapse Row" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse Curl" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand Squat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand Bench" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "+ Add set" })).toHaveLength(2);
  });

  it("shows every card collapsed when the screen loads, even ones added earlier", async () => {
    await startWorkout({ exercises: [{ exercise_id: "Bench" }, { exercise_id: "Squat" }] });
    render(<WorkoutPage />);
    expect(await screen.findByRole("button", { name: "Expand Bench" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand Squat" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add set" })).toBeNull();
  });
});
