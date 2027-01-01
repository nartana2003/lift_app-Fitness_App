// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import WorkoutDetailPage from "@/app/(tabs)/history/[id]/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/history/w1",
}));
// The picker has its own tests: here it only hands back a choice.
vi.mock("@/components/workout/ExercisePicker", () => ({
  ExercisePicker: ({ onAdd, onClose }: { onAdd: (ids: string[]) => void; onClose: () => void }) => (
    <div role="dialog">
      <button onClick={() => onAdd(["curl"])}>pick curl</button>
      <button onClick={onClose}>cancel picker</button>
    </div>
  ),
}));

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) })));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const at = new Date(Date.now() - 864e5).toISOString();
  await db.workouts.put({ id: "w1", started_at: at, ended_at: at, notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "we1", workout_id: "w1", exercise_id: "bench", position: 0 });
  await db.sets.put({ id: "s1", workout_exercise_id: "we1", set_no: 1, reps: 8, weight: 60, is_warmup: false, rir: null, completed_at: at });
});

async function openEdit() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense fallback={null}>
        <WorkoutDetailPage params={Promise.resolve({ id: "w1" })} />
      </Suspense>,
    );
  });
  const dots = await screen.findByRole("button", { name: "More options" });
  expect(screen.queryByRole("button", { name: /^Add set|Add exercises/ })).toBeNull();
  fireEvent.click(dots);
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  return view;
}
const done = () => fireEvent.click(screen.getByRole("button", { name: "Done" }));
const addCurl = async () => {
  fireEvent.click(screen.getByRole("button", { name: "+ Add exercises" }));
  fireEvent.click(screen.getByRole("button", { name: "pick curl" }));
  return screen.findByRole("region", { name: "curl" });
};

describe("workout detail: add missed sets and exercises", () => {
  it("adds a set with the last numbers, which can be changed and is kept after Done", async () => {
    await openEdit();
    fireEvent.click(screen.getByRole("button", { name: "Add set to bench" }));
    const reps = (await screen.findByRole("textbox", { name: "Reps, set 2" })) as HTMLInputElement;
    expect(reps.value).toBe("8");
    // Done right after typing: the value in the focused box is saved.
    act(() => reps.focus());
    fireEvent.change(reps, { target: { value: "6" } });
    done();
    expect(await screen.findByText("60kg × 6")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add set to bench" })).toBeNull();
    expect(await db.sets.count()).toBe(2);
  });

  it("only a set added in this edit can be removed", async () => {
    await openEdit();
    expect(screen.queryByRole("button", { name: /Remove set/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add set to bench" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove set 2" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Remove set/ })).toBeNull());
    expect((await db.sets.toArray()).map((s) => s.id)).toEqual(["s1"]);
  });

  it("adds an exercise with a blank set to fill in", async () => {
    await openEdit();
    const card = await addCurl();
    const reps = within(card).getByRole("textbox", { name: "Reps, set 1" }) as HTMLInputElement;
    expect(reps.value).toBe("");
    fireEvent.change(reps, { target: { value: "12" } });
    fireEvent.blur(reps);
    done();
    expect(await within(card).findByText("0kg × 12")).toBeTruthy();
    expect(await db.workout_exercises.count()).toBe(2);
  });

  it("drops an added exercise left blank on Done, and when leaving the page", async () => {
    const view = await openEdit();
    await addCurl();
    done();
    await waitFor(async () => expect(await db.workout_exercises.count()).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await addCurl();
    view.unmount();
    await waitFor(async () => expect(await db.workout_exercises.count()).toBe(1));
    expect(await db.sets.count()).toBe(1);
  });

  it("closing the picker adds nothing", async () => {
    await openEdit();
    fireEvent.click(screen.getByRole("button", { name: "+ Add exercises" }));
    fireEvent.click(screen.getByRole("button", { name: "cancel picker" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await db.workout_exercises.count()).toBe(1);
  });
});
