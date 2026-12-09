// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { HistoryList } from "@/components/HistoryList";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

const BENCH = {
  id: "bench",
  name: "Bench Press",
  muscle_groups: ["Chest"],
  secondary_groups: [],
  equipment: "barbell",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: ["https://img.test/bench.jpg"],
  tiktok_url: "",
};

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([BENCH]) })));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function seed(id: string, daysAgo: number, notes: string, exercises: { exercise_id: string; weight: number; n: number }[]) {
  const start = new Date(Date.now() - daysAgo * 864e5);
  await db.workouts.put({
    id,
    started_at: start.toISOString(),
    ended_at: new Date(start.getTime() + 45 * 60e3).toISOString(),
    notes,
    routine_id: null,
  });
  for (const [i, e] of exercises.entries()) {
    const weId = `${id}-we${i}`;
    await db.workout_exercises.put({ id: weId, workout_id: id, exercise_id: e.exercise_id, position: i });
    for (let s = 0; s < e.n; s++)
      await db.sets.put({
        id: `${weId}-s${s}`,
        workout_exercise_id: weId,
        set_no: s + 1,
        reps: 8,
        weight: e.weight,
        is_warmup: false,
        rir: null,
        completed_at: start.toISOString(),
      });
  }
}

describe("HistoryList cards", () => {
  it("shows duration, volume, records and a thumbnail per exercise, and links to the detail", async () => {
    await seed("w1", 9, "Push A", [{ exercise_id: "bench", weight: 50, n: 3 }]);
    await seed("w2", 2, "Push B", [
      { exercise_id: "bench", weight: 60, n: 3 },
      { exercise_id: "mystery-move", weight: 20, n: 2 },
    ]);
    render(<HistoryList />);

    const card = (await screen.findByText("Push B")).closest("a")!;
    expect(card).toHaveAttribute("href", "/history/w2");
    const c = within(card);
    expect(c.getByText("Duration")).toBeInTheDocument();
    expect(c.getByText("45m")).toBeInTheDocument();
    expect(c.getByText("Volume")).toBeInTheDocument();
    expect(c.getByText("1,760kg")).toBeInTheDocument();
    expect(c.getByText("Records").nextElementSibling).toHaveTextContent("3");
    expect(await c.findByText("3 x Bench Press")).toBeInTheDocument();
    expect(c.getByRole("img", { name: "Bench Press" })).toHaveAttribute("src", "https://img.test/bench.jpg");
    // No catalogue entry: letter in a grey circle, caption uses the id.
    expect(c.getByText("2 x mystery-move")).toBeInTheDocument();
    expect(c.getByText("M")).toBeInTheDocument();

    const first = within((await screen.findByText("Push A")).closest("a")!);
    expect(first.getByText("Records").nextElementSibling).toHaveTextContent("0");
  });

  it("leaves workouts older than 400 days off the list but still counts them as bests", async () => {
    await seed("old", 500, "Old day", [{ exercise_id: "bench", weight: 100, n: 1 }]);
    await seed("new", 1, "New day", [{ exercise_id: "bench", weight: 60, n: 1 }]);
    render(<HistoryList />);
    const card = within((await screen.findByText("New day")).closest("a")!);
    expect(card.getByText("Records").nextElementSibling).toHaveTextContent("0");
    expect(screen.queryByText("Old day")).toBeNull();
  });
});

describe("HistoryList delete menu", () => {
  it("the three-dot menu deletes a workout after confirming, and cancel keeps it", async () => {
    await seed("w1", 2, "Push A", [{ exercise_id: "bench", weight: 50, n: 2 }]);
    await seed("w2", 1, "Push B", [{ exercise_id: "bench", weight: 60, n: 2 }]);
    render(
      <>
        <HistoryList />
        <ConfirmDialogHost />
      </>,
    );
    await screen.findByText("Push B");

    fireEvent.click(screen.getAllByRole("button", { name: "Workout options" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete workout" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Delete this workout?" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await db.workouts.count()).toBe(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Workout options" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete workout" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Delete this workout?" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Push B")).toBeNull());
    expect(await db.workouts.count()).toBe(1);
    expect(screen.getByText("Push A")).toBeInTheDocument();
  });

  it("opening the menu does not navigate to the workout", async () => {
    await seed("w1", 1, "Push A", [{ exercise_id: "bench", weight: 50, n: 1 }]);
    render(<HistoryList />);
    await screen.findByText("Push A");
    fireEvent.click(screen.getByRole("button", { name: "Workout options" }));
    expect(screen.getByRole("button", { name: "Delete workout" })).toBeInTheDocument();
    expect(screen.getByText("Push A").closest("a")).toHaveAttribute("href", "/history/w1");
  });

  it("shows a muted empty state when there are no workouts, and hides it once there is one", async () => {
    const { unmount } = render(<HistoryList />);
    const msg = await screen.findByText("No workouts yet. Start one to see it here.");
    expect(msg).toHaveClass("text-muted");
    unmount();
    await seed("w1", 1, "Push A", [{ exercise_id: "bench", weight: 50, n: 1 }]);
    render(<HistoryList />);
    await screen.findByText("Push A");
    expect(screen.queryByText(/No workouts yet/)).toBeNull();
  });

  it("the options button and the Delete workout item are at least 44px tap targets, and the title keeps room", async () => {
    await seed("w1", 1, "Push A", [{ exercise_id: "bench", weight: 50, n: 1 }]);
    render(<HistoryList />);
    await screen.findByText("Push A");
    const opts = screen.getByRole("button", { name: "Workout options" });
    expect(opts).toHaveClass("size-11");
    fireEvent.click(opts);
    const del = screen.getByRole("button", { name: "Delete workout" });
    expect(del).toHaveClass("min-h-11", "min-w-11");
    expect(screen.getByText("Push A").closest("div.flex")).toHaveClass("pr-10");
  });
});
