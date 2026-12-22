// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { db, uuid } from "@/lib/offline/db";

// jsdom has no layout: the stand-in lists the chart's points so the values can be read.
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  LineChart: ({ data }: { data: { value: number }[] }) => <ol data-testid="chart">{data.map((d, i) => <li key={i}>{d.value}</li>)}</ol>,
  CartesianGrid: () => null,
  Line: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

const { ExerciseProgressModal } = await import("@/components/progress/ExerciseProgressModal");

const EX = "pull-up-test";
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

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

/** A finished session of a cardio exercise with sets as [duration_sec, distance_km]. */
async function cardioSession(exerciseId: string, startedAt: string, sets: [number, number][]) {
  const workout_id = uuid();
  const we = uuid();
  await db.workouts.add({ id: workout_id, started_at: startedAt, ended_at: startedAt, notes: null, routine_id: null });
  await db.workout_exercises.add({ id: we, workout_id, exercise_id: exerciseId, position: 0 });
  await db.sets.bulkAdd(
    sets.map(([duration_sec, distance_km], i) => ({ id: uuid(), workout_exercise_id: we, set_no: i + 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: startedAt, duration_sec, distance_km })),
  );
}

const stat = (label: string) => screen.getByText(label).nextElementSibling!.textContent;
const points = () => screen.getAllByRole("listitem").map((li) => li.textContent);

beforeAll(() => vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) }))));
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("ExerciseProgressModal: weighted exercise", () => {
  it("offers Est. Strength (selected), Weight and Volume, and no Reps", async () => {
    await session(daysAgo(10), [[8, 60]]);
    render(<ExerciseProgressModal exerciseId={EX} onClose={() => {}} />);
    const strength = await screen.findByRole("button", { name: "Est. Strength" });
    expect(strength).toHaveClass("bg-accent");
    expect(screen.getByRole("button", { name: "Weight" })).not.toHaveClass("bg-accent");
    expect(screen.getByRole("button", { name: "Volume" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reps" })).not.toBeInTheDocument();
    expect(screen.queryByText("Most reps in one set")).not.toBeInTheDocument();
  });

  it("starts on 3 months, so a session two months ago is in the chart", async () => {
    await session(daysAgo(60), [[10, 50]]);
    await session(daysAgo(5), [[8, 65]]);
    render(<ExerciseProgressModal exerciseId={EX} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Weight" }));
    expect(screen.getByRole("combobox")).toHaveValue("3m");
    expect(points()).toEqual(["50", "65"]);
    expect(stat("Latest")).toBe("65 kg");
    expect(stat("Change")).toBe("+15 kg");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1m" } });
    expect(points()).toEqual(["65"]);
  });

  it("a weighted warm-up alone does not make it weighted, but one weighted working set does", async () => {
    await session(daysAgo(20), [[6, 0], [5, 10, true]]);
    await session(daysAgo(10), [[4, 5]]);
    render(<ExerciseProgressModal exerciseId={EX} onClose={() => {}} />);
    expect(await screen.findByRole("button", { name: "Est. Strength" })).toBeInTheDocument();
  });
});

describe("ExerciseProgressModal: bodyweight exercise", () => {
  it("has no metric switch and charts most reps in one set with no unit", async () => {
    await session(daysAgo(40), [[6, 0], [5, 20, true]]);
    await session(daysAgo(3), [[11, 0], [9, 0]]);
    render(<ExerciseProgressModal exerciseId={EX} onClose={() => {}} />);
    expect(await screen.findByText("Most reps in one set")).toBeInTheDocument();
    for (const name of ["Est. Strength", "Weight", "Volume", "Reps"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(points()).toEqual(["6", "11"]);
    expect(stat("Latest")).toBe("11");
    expect(stat("Best")).toBe("11");
    expect(stat("Change")).toBe("+5");
  });
});

describe("ExerciseProgressModal: cardio exercise", () => {
  const RUN = "Running_Treadmill";
  it("shows Distance (default) and Time only, a fixed 3 months, no range select", async () => {
    await cardioSession(RUN, daysAgo(120), [[3600, 10]]);
    await cardioSession(RUN, daysAgo(20), [[1800, 5]]);
    await cardioSession(RUN, daysAgo(3), [[1740, 6]]);
    render(<ExerciseProgressModal exerciseId={RUN} onClose={() => {}} />);
    expect(await screen.findByRole("button", { name: "Distance" })).toHaveClass("bg-accent");
    expect(screen.getByRole("button", { name: "Time" })).not.toHaveClass("bg-accent");
    for (const name of ["Est. Strength", "Weight", "Volume", "Pace"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Last 3 months")).toBeInTheDocument();
    expect(screen.queryByText("Most reps in one set")).not.toBeInTheDocument();
    // The 120 day old session is left out.
    expect(points()).toEqual(["5", "6"]);
    // First and last dates sit under the trend line.
    const label = (d: string) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    expect(screen.getByText(label(daysAgo(20)))).toBeInTheDocument();
    expect(screen.getByText(label(daysAgo(3)))).toBeInTheDocument();
    expect(stat("Latest")).toBe("6 km");
    expect(stat("Best")).toBe("6 km");
    expect(stat("Change")).toBe("+1 km");

    fireEvent.click(screen.getByRole("button", { name: "Time" }));
    expect(points()).toEqual(["30", "29"]);
    expect(stat("Latest")).toBe("29 min");
    expect(stat("Best")).toBe("30 min");
    expect(stat("Change")).toBe("-1 min");
  });

  it("with no time or distance logged it shows the empty note", async () => {
    render(<ExerciseProgressModal exerciseId={RUN} onClose={() => {}} />);
    expect(await screen.findByText("No sessions in this range.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Distance" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pace" })).not.toBeInTheDocument();
  });
});

describe("ExerciseProgressModal: closing", () => {
  it("closes from the Close button and a tap outside, not a tap inside", async () => {
    const onClose = vi.fn();
    render(<ExerciseProgressModal exerciseId={EX} onClose={onClose} />);
    const heading = await screen.findByRole("heading", { level: 2, name: `${EX} — Progress` });
    expect(await screen.findByText("No sessions in this range.")).toBeInTheDocument();
    fireEvent.click(heading);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(heading.closest(".card")!.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
