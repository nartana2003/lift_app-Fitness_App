// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db, uuid } from "@/lib/offline/db";
import { getActive, startWorkout } from "@/lib/workout";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const { SessionLog, ViewProgress } = await import("@/components/ExerciseHistory");
const { PrHistory } = await import("@/components/PrHistory");
const { AddToWorkoutButton } = await import("@/components/AddToWorkoutButton");

const EX = "hip-abductor";

/** A finished session of EX with the given sets as [reps, weight, warmup?]. */
async function session(startedAt: string, sets: [number, number, boolean?][]) {
  const workout_id = uuid();
  const we = uuid();
  await db.workouts.add({ id: workout_id, started_at: startedAt, ended_at: startedAt, notes: null, routine_id: null });
  await db.workout_exercises.add({ id: we, workout_id, exercise_id: EX, position: 0 });
  await db.sets.bulkAdd(
    sets.map(([reps, weight, warm], i) => ({ id: uuid(), workout_exercise_id: we, set_no: i + 1, reps, weight, is_warmup: !!warm, rir: null, completed_at: startedAt })),
  );
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  push.mockClear();
});

describe("ViewProgress", () => {
  // The sheet reads the catalogue for the name; an empty one is enough here.
  beforeAll(() => vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) }))));
  afterAll(() => vi.unstubAllGlobals());

  it("says so when the exercise has never been logged, with no button", async () => {
    render(<ViewProgress exerciseId={EX} />);
    expect(await screen.findByText("You haven't logged this exercise yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View progress" })).not.toBeInTheDocument();
  });

  it("is a button, not a chart card, and does not repeat last time or the records", async () => {
    await session("2026-11-10T09:00:00.000Z", [[5, 10, true], [8, 23], [9, 23], [10, 23]]);
    render(<ViewProgress exerciseId={EX} />);
    const button = await screen.findByRole("button", { name: "View progress" });
    expect(button).toHaveAttribute("type", "button");
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText("Heaviest set over time")).not.toBeInTheDocument();
    expect(screen.queryByText("Log one more session to see your trend.")).not.toBeInTheDocument();
    expect(screen.queryByText("Last time")).not.toBeInTheDocument();
    expect(screen.queryByText("Heaviest")).not.toBeInTheDocument();
    expect(screen.queryByText(/1RM/)).not.toBeInTheDocument();
  });

  it("opens the progress sheet and closes it", async () => {
    await session("2026-11-10T09:00:00.000Z", [[10, 23]]);
    render(<ViewProgress exerciseId={EX} />);
    fireEvent.click(await screen.findByRole("button", { name: "View progress" }));
    expect(await screen.findByRole("heading", { level: 2, name: /— Progress$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("heading", { level: 2, name: /— Progress$/ })).not.toBeInTheDocument();
  });
});

describe("SessionLog", () => {
  it("renders nothing without sessions", async () => {
    const { container } = render(<SessionLog exerciseId={EX} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("says 1 session, not 1 sessions", async () => {
    await session("2026-11-10T09:00:00.000Z", [[10, 23]]);
    render(<SessionLog exerciseId={EX} />);
    expect(await screen.findByText("1 session")).toBeInTheDocument();
  });

  it("counts several sessions in a collapsed Collapsible and lists them when opened", async () => {
    await session("2026-11-03T09:00:00.000Z", [[10, 20]]);
    await session("2026-11-10T09:00:00.000Z", [[8, 23], [9, 23]]);
    const { container } = render(<SessionLog exerciseId={EX} />);
    expect(await screen.findByText("2 sessions")).toBeInTheDocument();
    expect(container.querySelector("details")).toBeNull();
    const toggle = screen.getByRole("button", { name: /History/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("8×23, 9×23")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("list");
    expect(within(list).getByText("8×23, 9×23")).toBeInTheDocument();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // Just the date and the sets: no est. 1RM column.
    expect(list.textContent).not.toMatch(/30|1RM/);
    fireEvent.click(toggle);
    expect(screen.queryByText("8×23, 9×23")).not.toBeInTheDocument();
  });

  it("lists only the 3 newest sessions, newest first, but counts them all", async () => {
    // Added out of date order so the list cannot pass by following insertion order.
    for (const [day, reps] of [[3, 7], [24, 10], [10, 8], [17, 9], [1, 6]]) {
      await session(`2026-11-${String(day).padStart(2, "0")}T09:00:00.000Z`, [[reps, 20]]);
    }
    render(<SessionLog exerciseId={EX} />);
    expect(await screen.findByText("5 sessions")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /History/ }));
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows.map((li) => li.textContent!.match(/\d+×20/)![0])).toEqual(["10×20", "9×20", "8×20"]);
  });
});

describe("PrHistory", () => {
  it("shows only the heaviest set when a weight was logged, not most reps, est. 1RM or volume", async () => {
    await session("2026-11-04T09:00:00.000Z", [[15, 15], [10, 15]]);
    await session("2026-11-10T09:00:00.000Z", [[9, 17.5], [10, 17.5]]);
    const { container } = render(<PrHistory exerciseId={EX} />);
    await screen.findByText("Records");
    expect(screen.getByText("Heaviest")).toBeInTheDocument();
    expect(screen.getByText("17.5kg")).toBeInTheDocument();
    expect(screen.getByText("9 reps")).toBeInTheDocument();
    expect(screen.queryByText("Most reps")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/15 reps|1RM|Best volume/);
  });

  it("shows most reps, with no weight, for a bodyweight exercise", async () => {
    await session("2026-11-04T09:00:00.000Z", [[12, 0], [15, 0]]);
    await session("2026-11-10T09:00:00.000Z", [[9, 0]]);
    const { container } = render(<PrHistory exerciseId={EX} />);
    await screen.findByText("Records");
    expect(screen.getByText("Most reps")).toBeInTheDocument();
    expect(screen.getByText("15 reps")).toBeInTheDocument();
    expect(screen.queryByText("Heaviest")).not.toBeInTheDocument();
    expect(container.textContent).not.toContain("kg");
  });

  it("renders nothing when only warm-ups were logged", async () => {
    await session("2026-11-10T09:00:00.000Z", [[12, 40, true]]);
    const { container } = render(<><PrHistory exerciseId={EX} /><SessionLog exerciseId={EX} /></>);
    await screen.findByText("1 session");
    expect(container.textContent).not.toContain("Records");
  });

  it("ignores warm-ups", async () => {
    await session("2026-11-10T09:00:00.000Z", [[12, 40, true], [8, 23]]);
    const { container } = render(<PrHistory exerciseId={EX} />);
    await screen.findByText("Records");
    expect(screen.getByText("23kg")).toBeInTheDocument();
    expect(container.textContent).not.toContain("40kg");
  });
});

/** The button once the running-workout read has finished (it is disabled until then). */
async function readyButton(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe("AddToWorkoutButton", () => {
  it("is already on the page, disabled, while the workout is still loading so nothing shifts", () => {
    render(<AddToWorkoutButton exerciseId={EX} />);
    expect(screen.getByRole("button", { name: "Add to workout" })).toBeDisabled();
  });

  it("starts a workout with the exercise and opens it when none is running", async () => {
    render(<AddToWorkoutButton exerciseId={EX} />);
    fireEvent.click(await readyButton("Add to workout"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    expect((await getActive())!.exercises.map((e) => e.exercise_id)).toEqual([EX]);
  });

  it("adds to the running workout in place, then shows it is in the workout", async () => {
    await startWorkout({ exercises: [{ exercise_id: "bench" }] });
    render(<AddToWorkoutButton exerciseId={EX} />);
    fireEvent.click(await readyButton("Add to workout"));
    expect(await screen.findByRole("button", { name: "In your workout" })).toBeDisabled();
    expect((await getActive())!.exercises.map((e) => e.exercise_id)).toEqual(["bench", EX]);
    expect(push).not.toHaveBeenCalled();
  });

  it("is disabled when the exercise is already in the workout, so it is never added twice", async () => {
    await startWorkout({ exercises: [{ exercise_id: EX }] });
    render(<AddToWorkoutButton exerciseId={EX} />);
    expect(await screen.findByRole("button", { name: "In your workout" })).toBeDisabled();
    expect((await getActive())!.exercises).toHaveLength(1);
  });
});
