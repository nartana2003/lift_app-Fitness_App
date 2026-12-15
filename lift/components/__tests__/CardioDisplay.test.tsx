// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db, type SetRow } from "@/lib/offline/db";
import WorkoutDetailPage from "@/app/(tabs)/history/[id]/page";
import { PrHistory } from "@/components/PrHistory";
import { SessionLog } from "@/components/ExerciseHistory";

// Cardio logged as time and distance where history is shown: workout detail
// (rows, records, editing), the exercise page's Records and History.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/history/w2",
}));

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) })));
});
afterAll(() => vi.unstubAllGlobals());

const BIKE = "Recumbent_Bike";
const day = 864e5;

async function session(id: string, daysAgo: number, sets: Partial<SetRow>[], exerciseId = BIKE) {
  const at = new Date(Date.now() - daysAgo * day);
  await db.workouts.put({ id, started_at: at.toISOString(), ended_at: new Date(at.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
  await db.workout_exercises.put({ id: `${id}-we`, workout_id: id, exercise_id: exerciseId, position: 0 });
  await db.sets.bulkPut(
    sets.map((s, i) => ({ id: `${id}-s${i}`, workout_exercise_id: `${id}-we`, set_no: i + 1, reps: 0, weight: 0, is_warmup: false, rir: null, completed_at: at.toISOString(), ...s })),
  );
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function openDetail(name = BIKE) {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <WorkoutDetailPage params={Promise.resolve({ id: "w2" })} />
      </Suspense>,
    );
  });
  await screen.findByRole("button", { name: "More options" });
  return screen.findByRole("region", { name });
}

describe("workout detail with cardio", () => {
  it("shows time and distance, not 0 x 0 kg, with the cardio records", async () => {
    await session("w1", 9, [{ duration_sec: 1200, distance_km: 4 }]);
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }, { duration_sec: 300, distance_km: null }]);
    const card = await openDetail();
    expect(within(card).getByText("Time & distance")).toBeInTheDocument();
    const rows = within(card).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("25:00 · 5.5 km");
    expect(rows[1]).toHaveTextContent("5:00");
    expect(card).not.toHaveTextContent("× 0");
    await waitFor(() => expect(rows[0]).toHaveTextContent("+5:00 · +1.5 km · -0:27 /km"));
    expect(rows[1].querySelector("svg")).toBeNull();
    expect(screen.getByTestId("detail-stats")).toHaveTextContent("Records3");
  });

  it("older cardio logged as kg x reps still shows as it was", async () => {
    await session("w2", 3, [{ reps: 20, weight: 5 }]);
    const card = await openDetail();
    expect(within(card).getByText("Weight & reps")).toBeInTheDocument();
    expect(within(card).getAllByRole("listitem")[0]).toHaveTextContent("5kg × 20");
  });

  it("edits a cardio set's time and distance and queues it for sync", async () => {
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }]);
    await openDetail();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const time = await screen.findByLabelText("Time, set 1");
    expect(time).toHaveValue("25:00");
    fireEvent.focus(time);
    fireEvent.change(time, { target: { value: "30:00" } });
    fireEvent.blur(time);
    await waitFor(async () => expect((await db.sets.get("w2-s0"))!.duration_sec).toBe(1800));
    const km = screen.getByLabelText("Km, set 1");
    fireEvent.focus(km);
    fireEvent.change(km, { target: { value: "" } });
    await waitFor(async () => expect((await db.sets.get("w2-s0"))!.distance_km).toBeNull());
    const queued = (await db.outbox.toArray()).filter((o) => o.table === "sets").map((o) => o.row);
    expect(queued.at(-1)).toMatchObject({ id: "w2-s0", duration_sec: 1800, distance_km: null });
  });

  it("the user's own exercise saved as cardio shows as cardio, even a set with nothing on it yet", async () => {
    const own = (id: string, name: string, category: string) =>
      db.custom_exercises.put({ id, name, muscle_groups: ["Quads"], secondary_groups: [], equipment: "Machine/Cable", category, mechanic: null, force: null, level: "beginner", instructions: [], image_urls: [], tiktok_url: "", custom: true });
    await own("custom-rower", "My rower", "cardio");
    await session("w2", 3, [{ duration_sec: null, distance_km: null }], "custom-rower");
    const card = await openDetail("My rower");
    await waitFor(() => expect(within(card).getByText("Time & distance")).toBeInTheDocument());
    // Saved as strength, the same empty set stays a weight and reps row (regression).
    await db.custom_exercises.update("custom-rower", { category: "strength" });
    await waitFor(() => expect(within(card).getByText("Weight & reps")).toBeInTheDocument());
  });
});

describe("workout detail quick edits", () => {
  const edit = async () => {
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  };
  const typeTime = (value: string) => {
    const time = screen.getByLabelText("Time, set 1");
    fireEvent.focus(time);
    fireEvent.change(time, { target: { value } });
    fireEvent.blur(time);
  };

  it("keeps both edits when the time and the distance change back to back", async () => {
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }]);
    await openDetail();
    await edit();
    await screen.findByLabelText("Time, set 1");
    typeTime("30:00");
    fireEvent.change(screen.getByLabelText("Km, set 1"), { target: { value: "7" } });
    await waitFor(async () => expect(await db.sets.get("w2-s0")).toMatchObject({ duration_sec: 1800, distance_km: 7 }));
    const queued = (await db.outbox.toArray()).filter((o) => o.table === "sets").map((o) => o.row);
    expect(queued.at(-1)).toMatchObject({ duration_sec: 1800, distance_km: 7 });
  });

  it("does not bring back a set that was removed elsewhere", async () => {
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }]);
    await openDetail();
    await edit();
    await screen.findByLabelText("Time, set 1");
    await db.sets.delete("w2-s0");
    // The screen has not re-rendered yet, so the box is still there to edit.
    typeTime("30:00");
    await new Promise((r) => setTimeout(r, 50));
    expect(await db.sets.get("w2-s0")).toBeUndefined();
    expect((await db.outbox.toArray()).filter((o) => o.table === "sets")).toEqual([]);
  });
});

describe("exercise page with cardio", () => {
  it("Records shows longest time, longest distance and best pace", async () => {
    await session("w1", 9, [{ duration_sec: 2400, distance_km: 0.8 }]);
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }]);
    render(<PrHistory exerciseId={BIKE} />);
    expect(await screen.findByText("Longest time")).toBeInTheDocument();
    expect(screen.getByText("40:00")).toBeInTheDocument();
    expect(screen.getByText("Longest distance")).toBeInTheDocument();
    expect(screen.getAllByText("5.5 km").length).toBeGreaterThan(0);
    expect(screen.getByText("Best pace")).toBeInTheDocument();
    expect(screen.getByText("4:33 /km")).toBeInTheDocument(); // the 0.8 km effort does not count
    expect(screen.queryByText("Heaviest")).not.toBeInTheDocument();
  });

  it("Records keeps the strength record for older cardio logged as kg x reps", async () => {
    await session("w1", 9, [{ reps: 20, weight: 5 }]);
    render(<PrHistory exerciseId={BIKE} />);
    expect(await screen.findByText("Heaviest")).toBeInTheDocument();
    expect(screen.queryByText("Longest time")).not.toBeInTheDocument();
  });

  it("History lists each session's time and distance", async () => {
    await session("w2", 3, [{ duration_sec: 1500, distance_km: 5.5 }, { duration_sec: 300 }]);
    render(<SessionLog exerciseId={BIKE} />);
    fireEvent.click(await screen.findByRole("button", { name: /History/ }));
    expect(await screen.findByText("25:00, 5.5 km · 5:00")).toBeInTheDocument();
  });
});
