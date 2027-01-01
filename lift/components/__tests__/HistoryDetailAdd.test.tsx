// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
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
        <ConfirmDialogHost />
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

  it("removes a set added in this edit without asking; the last set has no remove button", async () => {
    await openEdit();
    expect(screen.queryByRole("button", { name: /Remove set/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add set to bench" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove set 2 of bench" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Remove set/ })).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect((await db.sets.toArray()).map((s) => s.id)).toEqual(["s1"]);
  });

  it("asks before removing a set saved earlier: Cancel keeps it, Remove deletes it and a typed value does not bring it back", async () => {
    await db.sets.put({ ...(await db.sets.get("s1"))!, id: "s2", set_no: 2, reps: 6 });
    await openEdit();
    expect(screen.getAllByRole("button", { name: /^Remove set/ })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Remove set 2 of bench" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remove this set?" });
    expect(dialog.textContent).toContain("removed from your history for good");
    expect(dialog.textContent).not.toContain("exercise");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(await db.sets.count()).toBe(2);

    const reps = screen.getByRole("textbox", { name: "Reps, set 2" });
    act(() => reps.focus());
    fireEvent.change(reps, { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove set 2 of bench" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reps, set 2" })).toBeNull());
    expect((await db.sets.toArray()).map((s) => s.id)).toEqual(["s1"]);
    expect((await db.outbox.orderBy("seq").last())).toMatchObject({ table: "sets", op: "delete", row: { id: "s2" } });
    expect(screen.queryByRole("button", { name: /Remove set/ })).toBeNull();
  });

  it("a late save of a set that is already gone does not bring it back", async () => {
    await db.sets.put({ ...(await db.sets.get("s1"))!, id: "s2", set_no: 2 });
    await openEdit();
    const reps = screen.getByRole("textbox", { name: "Reps, set 2" });
    fireEvent.change(reps, { target: { value: "9" } });
    const gone = db.sets.delete("s2");
    fireEvent.blur(reps);
    await gone;
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reps, set 2" })).toBeNull());
    expect((await db.sets.toArray()).map((s) => s.id)).toEqual(["s1"]);
    expect(await db.outbox.count()).toBe(0);
  });

  it("says the exercise goes too when its only set is removed", async () => {
    await db.workout_exercises.put({ id: "we2", workout_id: "w1", exercise_id: "row", position: 1 });
    await db.sets.put({ ...(await db.sets.get("s1"))!, id: "s2", workout_exercise_id: "we2" });
    await openEdit();
    const card = screen.getByRole("region", { name: "row" });
    fireEvent.click(within(card).getByRole("button", { name: "Remove set 1 of row" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("the exercise is removed too");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "row" })).toBeNull());
    expect((await db.workout_exercises.toArray()).map((e) => e.id)).toEqual(["we1"]);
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
