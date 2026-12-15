// @vitest-environment jsdom
// The user's own exercise saved as cardio gets a minutes target in the routine
// editor, like built-in cardio; one saved as strength keeps sets and reps.
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type CustomExerciseRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { resetCustomCardio } from "@/lib/cardio";
import { listRoutines } from "@/lib/routines";
import { RoutineEditor } from "@/components/routines/RoutineEditor";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/routines/new",
  useSearchParams: () => new URLSearchParams(),
}));

const own = (id: string, name: string, category: string): CustomExerciseRow => ({
  id,
  name,
  muscle_groups: ["Quads"],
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
const ROWER = own("custom-rower", "My rower", "cardio");
const LIFT = own("custom-lift", "My lift", "strength");
const CATALOGUE = [ROWER, LIFT] as unknown as Exercise[];

vi.mock("@/lib/catalogue", () => ({
  loadCatalogue: async () => CATALOGUE,
  useCatalogue: () => ({ loading: false, exercises: CATALOGUE, get: (id: string) => CATALOGUE.find((e) => e.id === id) }),
}));
vi.mock("@/components/workout/ExercisePicker", () => ({
  ExercisePicker: ({ onAdd }: { onAdd: (ids: string[]) => void }) => <button onClick={() => onAdd([ROWER.id, LIFT.id])}>Pick both</button>,
}));

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetCustomCardio([]);
  await db.custom_exercises.bulkPut([ROWER, LIFT]);
});
afterEach(() => {
  cleanup();
  resetCustomCardio([]);
});

describe("routine editor with the user's own exercises", () => {
  it("gives own cardio a minutes box and own strength sets and reps, and saves them that way", async () => {
    render(<RoutineEditor />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add exercise" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick both" }));
    fireEvent.change(screen.getByPlaceholderText("Routine name (e.g. Push day)"), { target: { value: "Mix" } });
    const minutes = screen.getByLabelText("Minutes for My rower") as HTMLInputElement;
    expect(minutes.value).toBe("20");
    expect(screen.queryByLabelText("Minutes for My lift")).toBeNull();
    fireEvent.change(minutes, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
    await waitFor(async () => expect(await listRoutines()).toHaveLength(1));
    expect((await listRoutines())[0].exercises.map((e) => [e.exercise_id, e.target_sets, e.target_reps])).toEqual([
      [ROWER.id, 1, "30 min"],
      [LIFT.id, 3, "8-12"],
    ]);
  });
});
