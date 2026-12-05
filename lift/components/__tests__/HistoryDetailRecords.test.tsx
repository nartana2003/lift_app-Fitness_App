// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import WorkoutDetailPage from "@/app/(tabs)/history/[id]/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/history/w2",
}));

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) })));
});
afterAll(() => vi.unstubAllGlobals());

const day = 864e5;

async function seed(opts: { earlier: boolean }) {
  const later = new Date(Date.now() - 3 * day);
  const before = new Date(Date.now() - 9 * day);
  if (opts.earlier) {
    await db.workouts.put({ id: "w1", started_at: before.toISOString(), ended_at: new Date(before.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: "w1-we", workout_id: "w1", exercise_id: "ex", position: 0 });
    await db.sets.put({ id: "w1-s0", workout_exercise_id: "w1-we", set_no: 1, reps: 5, weight: 8, is_warmup: false, rir: null, completed_at: before.toISOString() });
  }
  await db.workouts.put({ id: "w2", started_at: later.toISOString(), ended_at: new Date(later.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
  await db.workout_exercises.put({ id: "w2-we", workout_id: "w2", exercise_id: "ex", position: 0 });
  // Set 1 beats the earlier 8 kg x 5; set 2 is lighter and earns nothing.
  await db.sets.put({ id: "w2-s0", workout_exercise_id: "w2-we", set_no: 1, reps: 5, weight: 10, is_warmup: false, rir: null, completed_at: later.toISOString() });
  await db.sets.put({ id: "w2-s1", workout_exercise_id: "w2-we", set_no: 2, reps: 5, weight: 6, is_warmup: false, rir: null, completed_at: later.toISOString() });
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function open() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <WorkoutDetailPage params={Promise.resolve({ id: "w2" })} />
      </Suspense>,
    );
  });
  await screen.findByRole("button", { name: "Delete workout" });
  return screen.findByRole("region", { name: "ex" });
}

function rows(card: HTMLElement) {
  return within(card).getAllByRole("listitem").filter((li) => li.className.includes("grid"));
}

describe("workout detail: record badges in the set row", () => {
  it("puts the badges in a third column on the right of the set row", async () => {
    await seed({ earlier: true });
    const card = await open();
    const badges = await within(card).findByRole("list", { name: "Records" });
    const row = badges.parentElement!;
    expect(row.tagName).toBe("LI");
    expect(row.className).toContain("grid-cols-[1.5rem_1fr_auto]");
    expect(row.className).toContain("items-center");
    // Third cell, after the set number and the weight and reps.
    expect(row.children).toHaveLength(3);
    expect(row.children[2]).toBe(badges);
    expect(row.children[1].textContent).toBe("10kg × 5");
    expect(badges.className).toContain("justify-end");
    expect(badges.className).toContain("flex-wrap");
    expect(within(badges).getByText("Weight")).toBeTruthy();
    expect(within(badges).getByText("Volume")).toBeTruthy();
  });

  it("the header row has a matching empty third cell", async () => {
    await seed({ earlier: true });
    const card = await open();
    const header = within(card).getByText("Set", { exact: true }).parentElement!;
    expect(header.className).toContain("grid-cols-[1.5rem_1fr_auto]");
    expect(header.children).toHaveLength(3);
    expect(header.children[2].textContent).toBe("");
  });

  it("shows badges only on the set that earned them", async () => {
    await seed({ earlier: true });
    const card = await open();
    await within(card).findByRole("list", { name: "Records" });
    const [first, second] = rows(card);
    expect(within(first).queryByRole("list", { name: "Records" })).not.toBeNull();
    expect(within(second).queryByRole("list", { name: "Records" })).toBeNull();
    // The second row still has three cells, so the columns line up.
    expect(second.children).toHaveLength(3);
    expect(within(card).getAllByRole("list", { name: "Records" })).toHaveLength(1);
  });

  it("shows no badges and no 1RM when nothing was beaten", async () => {
    await seed({ earlier: false });
    const card = await open();
    // The first ever session counts no record for any set here.
    expect(within(card).queryAllByRole("list", { name: "Records" })).toHaveLength(0);
    expect(screen.queryByText(/1RM/)).toBeNull();
  });

  it("long weights: Weight and Volume on one set, Reps on another, each in its own third cell", async () => {
    const later = new Date(Date.now() - 3 * day);
    const before = new Date(Date.now() - 9 * day);
    await db.workouts.put({ id: "w1", started_at: before.toISOString(), ended_at: new Date(before.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: "w1-we", workout_id: "w1", exercise_id: "ex", position: 0 });
    await db.sets.put({ id: "w1-s0", workout_exercise_id: "w1-we", set_no: 1, reps: 10, weight: 140, is_warmup: false, rir: null, completed_at: before.toISOString() });
    await db.workouts.put({ id: "w2", started_at: later.toISOString(), ended_at: new Date(later.getTime() + 40 * 60e3).toISOString(), notes: null, routine_id: null });
    await db.workout_exercises.put({ id: "w2-we", workout_id: "w2", exercise_id: "ex", position: 0 });
    await db.sets.put({ id: "w2-s0", workout_exercise_id: "w2-we", set_no: 1, reps: 12, weight: 142.5, is_warmup: false, rir: null, completed_at: later.toISOString() });
    await db.sets.put({ id: "w2-s1", workout_exercise_id: "w2-we", set_no: 2, reps: 11, weight: 140, is_warmup: false, rir: null, completed_at: later.toISOString() });
    const card = await open();
    await within(card).findAllByRole("list", { name: "Records" });
    const [first, second] = rows(card);
    const a = within(first).getByRole("list", { name: "Records" });
    const b = within(second).getByRole("list", { name: "Records" });
    expect(first.children[2]).toBe(a);
    expect(second.children[2]).toBe(b);
    expect(within(a).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Weight", "Volume"]);
    expect(within(b).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Reps"]);
    expect(first.children[1].textContent).toBe("142.5kg × 12");
  });

  it("edit mode renders the inputs beside the badges in the same row", async () => {
    await seed({ earlier: true });
    const card = await open();
    const badges = await within(card).findByRole("list", { name: "Records" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const row = badges.parentElement!;
    expect(within(row).getAllByRole("textbox")).toHaveLength(2);
    expect(row.children[2]).toBe(within(card).getByRole("list", { name: "Records" }));
    expect(within(card).getAllByRole("textbox")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(within(card).queryAllByRole("textbox")).toHaveLength(0);
  });
});
