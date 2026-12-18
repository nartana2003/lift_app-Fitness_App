// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useRef } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type ActiveSet, type SetRow } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import type { AnyPrType } from "@/lib/prs";
import { restTimer } from "@/lib/restTimer";
import { saveSettings } from "@/lib/settings";
import { ExerciseCard } from "@/components/workout/ExerciseCard";

// The last session was 3 days ago: the suggestion treats 14+ days as time off, so history stays recent.
const LAST_START = new Date(Date.now() - 3 * 864e5).toISOString();
const LAST_END = new Date(Date.now() - 3 * 864e5 + 3600e3).toISOString();

const EX_ID = "bench";
const CARD_ID = "card-1";

const bench: Exercise = {
  id: EX_ID,
  name: "Bench Press",
  muscle_groups: ["Chest"],
  secondary_groups: [],
  equipment: "Barbell",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
};

const set = (id: string, over: Partial<ActiveSet> = {}): ActiveSet => ({
  id,
  reps: "",
  weight: "",
  is_warmup: false,
  rir: null,
  done: false,
  ...over,
});

async function seedActive(sets: ActiveSet[], target_reps = "8-12") {
  await db.active.put({
    key: "active",
    id: "w-live",
    started_at: "2026-10-16T09:00:00.000Z",
    routine_id: null,
    name: null,
    exercises: [{ id: CARD_ID, exercise_id: EX_ID, sets, target_reps }],
  });
}

/** Last session: a 40kg warm-up, then 3x12 @ 60kg. */
async function seedHistory() {
  await db.workouts.put({
    id: "w-old",
    started_at: LAST_START,
    ended_at: LAST_END,
    notes: null,
    routine_id: null,
  });
  await db.workout_exercises.put({ id: "we-old", workout_id: "w-old", exercise_id: EX_ID, position: 0 });
  const row = (n: number, weight: number, warm = false): SetRow => ({
    id: `s-old-${n}`,
    workout_exercise_id: "we-old",
    set_no: n,
    reps: 12,
    weight,
    is_warmup: warm,
    rir: null,
    completed_at: LAST_END,
  });
  await db.sets.bulkPut([row(1, 40, true), row(2, 60), row(3, 60), row(4, 60)]);
}

const liveSets = async () => (await db.active.get("active"))!.exercises[0].sets;

/** Re-renders the card from Dexie the way the workout page does. */
function Harness({ onPr, closed = false }: { onPr: (name: string, prs: AnyPrType[]) => void; closed?: boolean }) {
  const w = useLiveQuery(() => db.active.get("active"), []);
  const ex = w?.exercises[0];
  const box = useRef<HTMLDivElement>(null);
  // Cards start collapsed; open it once, as a tap on the title does, unless the test is about the closed card.
  const opened = useRef(false);
  useEffect(() => {
    const btn = box.current?.querySelector<HTMLButtonElement>("button[aria-expanded='false']");
    if (!closed && !opened.current && btn) {
      opened.current = true;
      btn.click();
    }
  });
  return <div ref={box}>{ex ? <ExerciseCard ex={ex} info={bench} onPr={onPr} /> : null}</div>;
}

function renderCard(closed = false) {
  const onPr = vi.fn();
  render(<Harness onPr={onPr} closed={closed} />);
  return onPr;
}

/**
 * Waits until the Harness has opened the card. The heading shows while the card is still
 * collapsed, so waiting for it alone races the effect that opens the card.
 */
const opened = () => screen.findByRole("button", { name: "Collapse Bench Press" });

/** Set rows, in order, found via their tick button. */
const rows = () =>
  screen.getAllByRole("button", { name: /^(Complete|Undo) set$/ }).map((b) => b.parentElement as HTMLElement);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  restTimer.stop();
});

describe("ExerciseCard: exercise detail link", () => {
  it("links the picture to the exercise page marked as coming from the workout", async () => {
    await seedActive([set("a")]);
    renderCard();
    await screen.findByText("First time — set a baseline");
    const link = document.querySelector('a[href^="/exercises/"]');
    expect(link).toHaveAttribute("href", expect.stringContaining("?from=workout"));
  });
});

describe("ExerciseCard: previous-set column", () => {
  it("shows a baseline hint and dashes when there is no history", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    expect(await screen.findByText("First time — set a baseline")).toBeInTheDocument();
    for (const r of rows()) expect(within(r).getByText("—")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
  });

  it("shows last time's working sets per row, skipping last time's warm-up", async () => {
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c"), set("d")]);
    renderCard();
    expect(await screen.findByText("Last time: 3×12 @ 60kg")).toBeInTheDocument();
    await waitFor(() => expect(within(rows()[0]).getByText("60×12")).toBeInTheDocument());
    const r = rows();
    expect(within(r[1]).getByText("60×12")).toBeInTheDocument();
    expect(within(r[2]).getByText("60×12")).toBeInTheDocument();
    // Only three working sets last time, so the fourth row has nothing to compare against.
    expect(within(r[3]).getByText("—")).toBeInTheDocument();
    // Previous values become the input placeholders.
    const [weight, reps] = within(r[0]).getAllByRole("textbox");
    expect(weight).toHaveAttribute("placeholder", "60");
    expect(reps).toHaveAttribute("placeholder", "12");
  });

  it("shows previous weights in the user's unit", async () => {
    await saveSettings({ unit: "lb" });
    await seedHistory();
    await seedActive([set("a")]);
    renderCard();
    expect(await screen.findByText("Last time: 3×12 @ 132.3lb")).toBeInTheDocument();
    expect(within(rows()[0]).getByText("132.3×12")).toBeInTheDocument();
  });
});

describe("ExerciseCard: collapse", () => {
  it("starts collapsed to the picture, name and sets done, until opened", async () => {
    await seedActive([set("a", { weight: 50, reps: 8, done: true }), set("b")]);
    renderCard(true);
    await screen.findByRole("heading", { name: "Bench Press" });
    expect(screen.getByRole("button", { name: "Expand Bench Press" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("1 of 2 sets done")).toHaveTextContent("1/2");
    expect(screen.queryByRole("button", { name: /^(Complete|Undo) set$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Add set" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Bench Press" }));
    expect(rows()).toHaveLength(2);
  });

  it("tapping the title folds the card to the picture and name, and again unfolds it", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await opened();
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    expect(screen.queryByRole("button", { name: /^(Complete|Undo) set$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Add set" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Bench Press" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand Bench Press" }));
    expect(rows()).toHaveLength(2);
  });

  it("shows how many sets are done while folded, and updates as sets are ticked", async () => {
    await seedActive([set("a", { weight: 50, reps: 8, done: true }), set("b"), set("c")]);
    renderCard();
    await opened();
    expect(screen.queryByLabelText(/sets done/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    expect(screen.getByLabelText("1 of 3 sets done")).toHaveTextContent("1/3");
    fireEvent.click(screen.getByRole("button", { name: "Expand Bench Press" }));
    fireEvent.click(rows()[1].querySelector("button[aria-label='Complete set']") ?? screen.getAllByRole("button", { name: "Complete set" })[0]);
    await waitFor(async () => expect((await liveSets()).filter((s) => s.done)).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    expect(screen.getByLabelText("2 of 3 sets done")).toHaveTextContent("2/3");
  });

  it("starts open when just added (startOpen), and a fold sticks through re-renders", async () => {
    await seedActive([set("a"), set("b")]);
    function Open() {
      const w = useLiveQuery(() => db.active.get("active"), []);
      const ex = w?.exercises[0];
      return ex ? <ExerciseCard ex={ex} info={bench} onPr={() => {}} startOpen /> : null;
    }
    render(<Open />);
    expect(await screen.findByRole("button", { name: "Collapse Bench Press" })).toHaveAttribute("aria-expanded", "true");
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "+ Add set" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    // A Dexie write re-renders the card with startOpen still true: it stays folded.
    const s = await liveSets();
    await db.active.update("active", { exercises: [{ id: CARD_ID, exercise_id: EX_ID, sets: [...s, set("c")], target_reps: "8-12" }] });
    await waitFor(() => expect(screen.getByLabelText("0 of 3 sets done")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Expand Bench Press" })).toHaveAttribute("aria-expanded", "false");
  });

  it("opens once when startOpen turns true after the first render, and not again after a fold", async () => {
    await seedActive([set("a")]);
    const ex = (await db.active.get("active"))!.exercises[0];
    const card = (open: boolean) => <ExerciseCard ex={ex} info={bench} onPr={() => {}} startOpen={open} />;
    const { rerender } = render(card(false));
    expect(await screen.findByRole("button", { name: "Expand Bench Press" })).toBeInTheDocument();
    rerender(card(true));
    expect(screen.getByRole("button", { name: "Collapse Bench Press" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    rerender(card(true));
    expect(screen.getByRole("button", { name: "Expand Bench Press" })).toBeInTheDocument();
    // Dropping the flag does not fold a card the user opened.
    fireEvent.click(screen.getByRole("button", { name: "Expand Bench Press" }));
    rerender(card(false));
    expect(screen.getByRole("button", { name: "Collapse Bench Press" })).toBeInTheDocument();
  });

  it("keeps the entered values while folded", async () => {
    await seedActive([set("a", { reps: 8, weight: 50 })]);
    renderCard();
    await opened();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bench Press" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Bench Press" }));
    expect(screen.getByDisplayValue("8")).toBeInTheDocument();
  });
});

describe("ExerciseCard: logging a set", () => {
  it("entering weight and reps then ticking marks the set done and starts the rest timer", async () => {
    await seedActive([set("a"), set("b")]);
    const onPr = renderCard();
    await opened();

    const [weight, reps] = within(rows()[0]).getAllByRole("textbox");
    fireEvent.change(weight, { target: { value: "62.5" } });
    fireEvent.change(reps, { target: { value: "8" } });
    await waitFor(async () => expect((await liveSets())[0]).toMatchObject({ weight: 62.5, reps: 8 }));

    fireEvent.click(within(rows()[0]).getByRole("button", { name: "Complete set" }));
    await waitFor(async () => expect((await liveSets())[0]).toMatchObject({ done: true, weight: 62.5, reps: 8 }));
    expect(await within(rows()[0]).findByRole("button", { name: "Undo set" })).toBeInTheDocument();
    expect(restTimer.get()).toMatchObject({ total: 90, label: "Rest · Bench Press" });
    // First time logging this exercise: no PR celebration.
    expect(onPr).not.toHaveBeenCalled();
    // The other set is untouched.
    expect((await liveSets())[1]).toMatchObject({ done: false, weight: "", reps: "" });
  });

  it("does not ask how the set felt by default", async () => {
    await seedActive([set("a", { weight: 60, reps: 10 })]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Complete set" }));
    await screen.findByRole("button", { name: "Undo set" });
    expect(screen.queryByText("How many more reps could you have done?")).toBeNull();
  });

  it("does not ask how the set felt when the preference is off", async () => {
    await saveSettings({ rirPrompt: false });
    await seedActive([set("a", { weight: 60, reps: 10 })]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Complete set" }));
    await screen.findByRole("button", { name: "Undo set" });
    expect(screen.queryByText("How many more reps could you have done?")).toBeNull();
  });

  it("asks how the set felt and stores the rating when the preference is on", async () => {
    await saveSettings({ rirPrompt: true });
    await seedActive([set("a", { weight: 60, reps: 10 })]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Complete set" }));
    expect(await screen.findByText("How many more reps could you have done?")).toBeInTheDocument();
    for (const n of [1, 2, 3, 4, 5]) expect(screen.getByRole("button", { name: `${n} more reps` })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "2 more reps" }));
    await waitFor(async () => expect((await liveSets())[0].rir).toBe(2));
    await waitFor(() => expect(screen.queryByText("How many more reps could you have done?")).toBeNull());
  });

  it("undo un-ticks a done set", async () => {
    await seedActive([set("a", { weight: 60, reps: 10, done: true, rir: 2 })]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Undo set" }));
    await waitFor(async () => expect((await liveSets())[0].done).toBe(false));
    expect(await screen.findByRole("button", { name: "Complete set" })).toBeInTheDocument();
  });

  it("reports a PR when the set beats history", async () => {
    await seedHistory();
    await seedActive([set("a", { weight: 70, reps: 5 })]);
    const onPr = renderCard();
    await screen.findByText("Last time: 3×12 @ 60kg");
    fireEvent.click(screen.getByRole("button", { name: "Complete set" }));
    await waitFor(() => expect(onPr).toHaveBeenCalled());
    const [name, prs] = onPr.mock.calls[0] as [string, AnyPrType[]];
    expect(name).toBe("Bench Press");
    expect(prs).toContain("weight");
  });

  it("+ Add set appends a set copying the last one", async () => {
    await seedActive([set("a", { weight: 50, reps: 10 })]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "+ Add set" }));
    await waitFor(async () => expect(await liveSets()).toHaveLength(2));
    expect((await liveSets())[1]).toMatchObject({ weight: 50, reps: 10, done: false, is_warmup: false });
    await waitFor(() => expect(rows()).toHaveLength(2));
  });
});

describe("ExerciseCard: warm-up toggle", () => {
  it("tapping the set number marks it a warm-up, renumbers working sets, and toggles back", async () => {
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    await opened();
    const numbers = () => rows().map((r) => within(r).getByTitle("Tap to toggle warm-up").textContent);
    expect(numbers()).toEqual(["1", "2", "3"]);

    fireEvent.click(within(rows()[0]).getByTitle("Tap to toggle warm-up"));
    await waitFor(() => expect(numbers()).toEqual(["W", "1", "2"]));
    expect((await liveSets()).map((s) => s.is_warmup)).toEqual([true, false, false]);

    fireEvent.click(within(rows()[0]).getByTitle("Tap to toggle warm-up"));
    await waitFor(() => expect(numbers()).toEqual(["1", "2", "3"]));
    expect((await liveSets())[0].is_warmup).toBe(false);
  });
});

describe("ExerciseCard: suggestion tap-to-apply", () => {
  it("shows today's suggestion from last time's sets", async () => {
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    // 3x12 at the top of 8-12 on a barbell: add 2.5kg and drop to 8 reps.
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toHaveTextContent("Use");
    expect(screen.getByText("Suggestion")).toBeInTheDocument();
    // No explanation text under it.
    expect(screen.queryByText(/Hit 12 on every set/)).toBeNull();
  });

  it("tapping fills only the working sets, leaving a ticked warm-up as it is", async () => {
    await seedHistory();
    await seedActive([
      set("warm", { is_warmup: true, weight: 40, reps: 10, done: true }),
      set("todo0"),
      set("todo1"),
      set("todo2", { weight: 55, reps: 6 }),
    ]);
    renderCard();
    // A ticked warm-up is not a logged working set: the box and Use stay.
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 3×8 @ 62.5kg/ }));
    await waitFor(async () => {
      const s = await liveSets();
      expect(s[1]).toMatchObject({ weight: 62.5, reps: 8 });
      expect(s[2]).toMatchObject({ weight: 62.5, reps: 8 });
      expect(s[3]).toMatchObject({ weight: 62.5, reps: 8 });
    });
    const s = await liveSets();
    expect(s[0]).toMatchObject({ weight: 40, reps: 10, is_warmup: true, done: true });
    // The inputs reflect the applied values.
    await waitFor(() => {
      const [w, r] = within(rows()[2]).getAllByRole("textbox");
      expect(w).toHaveValue("62.5");
      expect(r).toHaveValue("8");
    });
  });

  it("hides the suggestion once Use is tapped, after filling the sets", async () => {
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 3×8 @ 62.5kg/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull());
    expect(screen.queryByText("Suggestion")).toBeNull();
    await waitFor(async () => expect((await liveSets()).every((x) => x.weight === 62.5 && x.reps === 8)).toBe(true));
  });

  it("shows today's working set count, not last session's top-weight count", async () => {
    await seedHistory(); // last time: 3 working sets
    await seedActive([set("a"), set("b"), set("c"), set("d")]);
    renderCard();
    expect(await screen.findByRole("button", { name: "Use suggestion: 4×8 @ 62.5kg" })).toBeInTheDocument();
    expect(screen.getByText("4×8 @ 62.5kg")).toBeInTheDocument();
  });

  it("does not count warm-up sets in the shown set count", async () => {
    await seedHistory();
    await seedActive([set("w", { is_warmup: true }), set("a"), set("b")]);
    renderCard();
    expect(await screen.findByRole("button", { name: "Use suggestion: 2×8 @ 62.5kg" })).toBeInTheDocument();
  });

  it("falls back to the suggestion's own count when today has no working sets", async () => {
    await seedHistory();
    await seedActive([set("w", { is_warmup: true })]);
    renderCard();
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
  });

  it("collapses to one grey line with no Use button once a working set is done", async () => {
    await seedHistory();
    await seedActive([set("a", { weight: 60, reps: 12, done: true, rir: 2 }), set("b"), set("c")]);
    renderCard();
    expect(await screen.findByText("Suggested 3×8 @ 62.5kg")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
    expect(screen.queryByText("Suggestion")).toBeNull();
  });

  it("collapses after the first set is ticked, and opens again when it is undone", async () => {
    await seedHistory();
    await seedActive([set("a", { weight: 60, reps: 10 }), set("b"), set("c")]);
    renderCard();
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
    expect(screen.queryByText(/^Suggested /)).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Complete set" })[0]);
    expect(await screen.findByText("Suggested 3×8 @ 62.5kg")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo set" }));
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
    expect(screen.queryByText(/^Suggested /)).toBeNull();
  });

  it("hides the suggestion once every set is done", async () => {
    await seedHistory();
    await seedActive([set("a", { weight: 60, reps: 12, done: true, rir: 2 })]);
    renderCard();
    await screen.findByText("Last time: 3×12 @ 60kg");
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
  });

  it("shows nothing when the Suggestions preference is off, but keeps the Last time line", async () => {
    await saveSettings({ suggestions: false });
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    await screen.findByText("Last time: 3×12 @ 60kg");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", { name: /Use suggestion/ })).toBeNull();
    expect(screen.queryByText("Suggestion")).toBeNull();
  });

  it("shows the suggestion again when the preference is turned back on", async () => {
    await saveSettings({ suggestions: false });
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    await screen.findByText("Last time: 3×12 @ 60kg");
    await saveSettings({ suggestions: true });
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// UI-05: the suggestion is rule-based only. No AI request is made for it.
// ---------------------------------------------------------------------------

describe("ExerciseCard: suggestion makes no AI request", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("shows the rule suggestion as the single suggestion and calls no route", async () => {
    await seedHistory();
    await seedActive([set("a"), set("b"), set("c")]);
    renderCard();
    expect(await screen.findByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
    expect(screen.getAllByText("Suggestion")).toHaveLength(1);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    // Still the rule numbers after any background work would have finished.
    expect(screen.getByRole("button", { name: "Use suggestion: 3×8 @ 62.5kg" })).toBeInTheDocument();
  });

  it("shows the rule suggestion offline, straight away", async () => {
    const spy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      await seedHistory();
      await seedActive([set("a")]);
      renderCard();
      expect(await screen.findByRole("button", { name: /Use suggestion: 1×8 @ 62\.5kg/ })).toBeInTheDocument();
      await settle();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("calls no route without history, once every set is done, or after a set is ticked", async () => {
    await seedActive([set("a")]);
    const first = render(<Harness onPr={vi.fn()} />);
    await screen.findByText("First time — set a baseline");
    await settle();
    first.unmount();

    await seedHistory();
    await seedActive([set("a", { weight: 60, reps: 12, done: true, rir: 2 })]);
    const second = render(<Harness onPr={vi.fn()} />);
    await screen.findByText("Last time: 3×12 @ 60kg");
    await settle();
    second.unmount();

    await seedActive([set("a"), set("b")]);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Use suggestion: 2×8 @ 62\.5kg/ }));
    await waitFor(async () => expect((await liveSets())[0]).toMatchObject({ weight: 62.5, reps: 8 }));
    fireEvent.click(screen.getAllByRole("button", { name: "Complete set" })[0]);
    await waitFor(async () => expect((await liveSets())[0].done).toBe(true));
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ExerciseCard: swipe a set to delete it", () => {
  beforeEach(() => {
    // jsdom has no PointerEvent, so clientX would be dropped.
    vi.stubGlobal("PointerEvent", class extends MouseEvent {});
  });
  afterEach(() => vi.unstubAllGlobals());

  const swipeLeft = (row: HTMLElement, dx = -90) => {
    fireEvent.pointerDown(row, { clientX: 200, clientY: 10 });
    fireEvent.pointerMove(row, { clientX: 200 + dx, clientY: 10 });
    fireEvent.pointerUp(row, { clientX: 200 + dx, clientY: 10 });
  };

  // A real tap is a press, a release and a click in one place.
  const tap = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { clientX: 100, clientY: 10 });
    fireEvent.pointerUp(el, { clientX: 100, clientY: 10 });
    fireEvent.click(el);
  };

  it("has no - Set button any more", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await screen.findAllByRole("button", { name: "Complete set" });
    expect(screen.queryByRole("button", { name: /− Set/ })).toBeNull();
  });

  it("swiping a row left and pressing Delete removes that set only", async () => {
    await seedActive([set("a"), set("b", { done: true }), set("c")]);
    renderCard();
    await screen.findAllByRole("button", { name: /set$/ });
    swipeLeft(rows()[1].parentElement as HTMLElement);
    const del = screen.getByRole("button", { name: "Delete" });
    fireEvent.click(del);
    await waitFor(async () => expect((await liveSets()).map((s) => s.id)).toEqual(["a", "c"]));
  });

  it("a short drag snaps back and deletes nothing", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await screen.findAllByRole("button", { name: "Complete set" });
    const wrap = rows()[0].parentElement as HTMLElement;
    swipeLeft(wrap, -20);
    expect(wrap.style.transform).toBe("translateX(0px)");
    expect((await liveSets()).length).toBe(2);
  });

  it("tapping an open row closes it without ticking the set", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await screen.findAllByRole("button", { name: "Complete set" });
    const wrap = rows()[0].parentElement as HTMLElement;
    swipeLeft(wrap);
    expect(wrap.style.transform).toBe("translateX(-80px)");
    tap(screen.getAllByRole("button", { name: "Complete set" })[0]);
    expect(wrap.style.transform).toBe("translateX(0px)");
    expect((await liveSets())[0].done).toBe(false);
  });

  it("a mouse drag stays open: the click that ends the drag does not close the row or tick the set", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await screen.findAllByRole("button", { name: "Complete set" });
    const wrap = rows()[0].parentElement as HTMLElement;
    swipeLeft(wrap);
    // A mouse release after a drag fires a click on the row; a touch swipe does not.
    fireEvent.click(wrap);
    expect(wrap.style.transform).toBe("translateX(-80px)");
    expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
    // The next tap on the row closes it as before, without ticking.
    tap(screen.getAllByRole("button", { name: "Complete set" })[0]);
    expect(wrap.style.transform).toBe("translateX(0px)");
    expect((await liveSets()).map((s) => s.done)).toEqual([false, false]);
  });

  it("after a touch swipe (no trailing click) the first tap still closes the row", async () => {
    await seedActive([set("a"), set("b")]);
    renderCard();
    await screen.findAllByRole("button", { name: "Complete set" });
    const wrap = rows()[0].parentElement as HTMLElement;
    swipeLeft(wrap);
    expect(wrap.style.transform).toBe("translateX(-80px)");
    tap(wrap);
    expect(wrap.style.transform).toBe("translateX(0px)");
  });

  it("a plain tap on a closed row's tick still ticks the set", async () => {
    await seedActive([set("a")]);
    renderCard();
    tap((await screen.findAllByRole("button", { name: "Complete set" }))[0]);
    await waitFor(async () => expect((await liveSets())[0].done).toBe(true));
  });
});

describe("ExerciseCard: options menu", () => {
  it("is closed at first and opens with Rest, Swap exercise and Remove exercise, no Move up or Move down", async () => {
    await seedActive([set("a")]);
    renderCard();
    await opened();
    expect(screen.queryByRole("button", { name: /Swap exercise/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    expect(screen.getByRole("combobox", { name: "Rest timer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Swap exercise/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove exercise" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move up/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move down/ })).not.toBeInTheDocument();
  });

  it("opens as a floating popover under the dots and shows the current rest time", async () => {
    await seedActive([set("a")]);
    renderCard();
    await opened();
    const dots = screen.getByRole("button", { name: "Options" });
    expect(dots).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(dots);
    expect(dots).toHaveAttribute("aria-expanded", "true");
    const popover = screen.getByRole("group", { name: "Exercise options" });
    expect(popover).toHaveClass("absolute", "right-0");
    expect(popover.parentElement).toBe(dots.parentElement);
    // The visible value plus the matching option in the hidden picker.
    expect(within(popover).getAllByText("1:30")).toHaveLength(2);
    expect(within(popover).getByRole("combobox", { name: "Rest timer" })).toHaveValue("90");
    expect(within(popover).getByRole("button", { name: "Remove exercise" })).toHaveClass("text-bad");
  });

  it("closes on Escape and on a tap outside, but not on a tap inside", async () => {
    await seedActive([set("a")]);
    renderCard();
    await opened();
    const dots = screen.getByRole("button", { name: "Options" });

    fireEvent.click(dots);
    fireEvent.pointerDown(screen.getByRole("group", { name: "Exercise options" }));
    expect(screen.getByRole("group", { name: "Exercise options" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Exercise options" })).not.toBeInTheDocument();

    fireEvent.click(dots);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group", { name: "Exercise options" })).not.toBeInTheDocument();
  });

  it("changing the rest timer saves it for the exercise and shows the new value", async () => {
    await seedActive([set("a")]);
    renderCard();
    await opened();
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Rest timer" }), { target: { value: "120" } });
    const popover = screen.getByRole("group", { name: "Exercise options" });
    await waitFor(() => expect(within(popover).getByRole("combobox", { name: "Rest timer" })).toHaveValue("120"));
    await waitFor(() => expect(within(popover).getAllByText("2:00")).toHaveLength(2));
    const { getRestSec } = await import("@/lib/workout");
    expect(await getRestSec(EX_ID)).toBe(120);
  });

  it("Swap exercise closes the popover and opens the swap sheet", async () => {
    // The swap sheet loads the exercise catalogue; answer it with an empty list.
    const fetchStub = vi.fn().mockResolvedValue(new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchStub);
    try {
      await seedActive([set("a")]);
      renderCard();
      await opened();
      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      fireEvent.click(screen.getByRole("button", { name: /Swap exercise/ }));
      expect(screen.queryByRole("group", { name: "Exercise options" })).not.toBeInTheDocument();
      await waitFor(() => expect(fetchStub).toHaveBeenCalled());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Remove exercise removes the card from the workout", async () => {
    await seedActive([set("a")]);
    renderCard();
    await opened();
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove exercise" }));
    await waitFor(async () => expect((await db.active.get("active"))?.exercises ?? []).toHaveLength(0));
  });
});
