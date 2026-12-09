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
  await screen.findByRole("button", { name: "More options" });
  return screen.findByRole("region", { name: "ex" });
}

function rows(card: HTMLElement) {
  return within(card).getAllByRole("listitem");
}

// The combined record badge of a row: the element holding the trophy, or null.
function badge(row: HTMLElement) {
  return row.querySelector("svg")?.parentElement ?? null;
}

describe("workout detail: one combined record badge per set", () => {
  it("shows the gain over the old best on one line, right-aligned in the set row", async () => {
    await seed({ earlier: true });
    const card = await open();
    const b = await within(card).findByText("+2kg · +10kg vol");
    expect(b.tagName).toBe("P");
    expect(b.querySelector("svg")).not.toBeNull();
    // Screen readers hear what the gains are.
    expect(b.textContent).toBe("Records: +2kg · +10kg vol");
    const row = b.parentElement!;
    expect(row.tagName).toBe("LI");
    // Wraps as a whole to its own line when narrow; vertically centred; pushed to the right edge.
    expect(row.className).toContain("flex-wrap");
    expect(row.className).toContain("items-center");
    expect(row.className).toContain("px-2");
    expect(row.className).toContain("min-h-[34px]");
    expect(row.children).toHaveLength(3);
    expect(row.children[1].textContent).toBe("10kg × 5");
    expect(row.children[2]).toBe(b);
    for (const c of ["ml-auto", "whitespace-nowrap", "shrink-0", "rounded-full", "border-border"]) expect(b.className).toContain(c);
  });

  it("the header row keeps its three columns", async () => {
    await seed({ earlier: true });
    const card = await open();
    const header = within(card).getByText("Set", { exact: true }).parentElement!;
    expect(header.className).toContain("grid-cols-[1.5rem_1fr_auto]");
    expect(header.children).toHaveLength(3);
    expect(header.children[2].textContent).toBe("");
  });

  it("shows a badge only on the set that earned it", async () => {
    await seed({ earlier: true });
    const card = await open();
    await within(card).findByText("+2kg · +10kg vol");
    const [first, second] = rows(card);
    expect(badge(first)).not.toBeNull();
    expect(badge(second)).toBeNull();
    expect(second.children[1].textContent).toBe("6kg × 5");
    expect(card.querySelectorAll("li svg")).toHaveLength(1);
  });

  it("shows no badges and no 1RM when nothing was beaten", async () => {
    await seed({ earlier: false });
    const card = await open();
    // The first ever session counts no record for any set here.
    expect(card.querySelectorAll("li svg")).toHaveLength(0);
    expect(screen.queryByText(/Records:/)).toBeNull();
    expect(screen.queryByText(/1RM/)).toBeNull();
  });

  it("long weights: weight and volume combined on one set, one more rep on another", async () => {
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
    await within(card).findByText("+2.5kg · +310kg vol");
    const [first, second] = rows(card);
    expect(badge(first)!.textContent).toBe("Records: +2.5kg · +310kg vol");
    expect(badge(second)!.textContent).toBe("Records: +1 rep");
    expect(first.children[1].textContent).toBe("142.5kg × 12");
  });

  it("shows gains in pounds when the unit is lb", async () => {
    await db.meta.put({ key: "settings", value: { unit: "lb" } });
    await seed({ earlier: true });
    const card = await open();
    // 2 kg is 4.4 lb; 10 kg of volume is 22 lb.
    expect(await within(card).findByText("+4.4lb · +22lb vol")).toBeTruthy();
  });

  it("edit mode renders the inputs and the badge in the same row", async () => {
    await seed({ earlier: true });
    const card = await open();
    const b = await within(card).findByText("+2kg · +10kg vol");
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    const row = b.parentElement!;
    expect(within(row).getAllByRole("textbox")).toHaveLength(2);
    expect(row.children[2]).toBe(within(card).getByText("+2kg · +10kg vol"));
    expect(within(card).getAllByRole("textbox")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(within(card).queryAllByRole("textbox")).toHaveLength(0);
  });
});
