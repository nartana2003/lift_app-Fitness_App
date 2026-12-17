// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Exercise } from "@/lib/exercises";
import { swapKey } from "@/lib/catchUpSwaps";
import { db } from "@/lib/offline/db";

const { CATALOGUE, state } = vi.hoisted(() => {
  const ex = (id: string, name: string, muscle: string) => ({
    id, name, muscle_groups: [muscle], secondary_groups: [], equipment: "Dumbbell", category: "strength",
    mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "",
  });
  return {
    CATALOGUE: [ex("curl", "Dumbbell Curl", "Biceps"), ex("hammer", "Hammer Curl", "Biceps"), ex("dip", "Bench Dip", "Triceps")] as unknown as Exercise[],
    state: { query: "" },
  };
});

const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.query),
  usePathname: () => "/exercises",
}));
vi.mock("@/lib/catalogue", () => {
  const byId = new Map(CATALOGUE.map((e) => [e.id, e]));
  return { useCatalogue: () => ({ loading: false, exercises: CATALOGUE, get: (id: string) => byId.get(id) }) };
});

import ExercisesPage from "@/app/(tabs)/exercises/page";

beforeEach(async () => {
  localStorage.clear();
  await Promise.all(db.tables.map((t) => t.clear()));
  push.mockReset();
  replace.mockReset();
});

describe("Exercises tab in swap mode", () => {
  it("lists the muscle's exercises, saves the pick with the week and returns to the plan", async () => {
    state.query = "m=Biceps&swap=2026-10-17%7Ccurl&week=2026-10-12&back=%2Fprogress";
    render(<ExercisesPage />);
    expect(screen.getByRole("heading", { name: "Pick a replacement" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Choose an exercise to use instead of Dumbbell Curl on");
    expect(screen.queryByText("Bench Dip")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Hammer Curl"));
    // Saved before going back, so the plan shows the pick at once.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/progress"));
    expect((await db.catch_up_weeks.get("2026-10-12"))?.data.swaps).toEqual({ [swapKey("2026-10-17", "curl")]: "hammer" });
    // Queued for sync like any other change.
    expect((await db.outbox.toArray()).map((i) => [i.table, i.row.week])).toEqual([["catch_up_weeks", "2026-10-12"]]);
  });

  it("only returns to a path inside the app", async () => {
    state.query = "m=Biceps&swap=2026-10-17%7Ccurl&week=2026-10-12&back=%2F%2Fevil.example";
    render(<ExercisesPage />);
    fireEvent.click(screen.getByText("Hammer Curl"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/progress"));
  });

  it("a week that is not a day key saves nothing but still goes back", async () => {
    state.query = "m=Biceps&swap=2026-10-17%7Ccurl&week=nonsense&back=%2Fprogress";
    render(<ExercisesPage />);
    fireEvent.click(screen.getByText("Hammer Curl"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/progress"));
    expect(await db.catch_up_weeks.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("without swap params it is the normal browser: cards open the exercise", () => {
    state.query = "m=Biceps";
    render(<ExercisesPage />);
    expect(screen.getByRole("heading", { name: "Exercises" })).toBeInTheDocument();
    expect(screen.getByText("Hammer Curl").closest("a")).toHaveAttribute("href", "/exercises/hammer");
    expect(push).not.toHaveBeenCalled();
  });
});
