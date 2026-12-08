// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import WorkoutDetailPage from "@/app/(tabs)/history/[id]/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/history/w1",
}));

const ex = (id: string, name: string, muscle_groups: Exercise["muscle_groups"], secondary_groups: Exercise["secondary_groups"] = []): Exercise => ({
  id,
  name,
  muscle_groups,
  secondary_groups,
  equipment: "Barbell",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
});

beforeAll(() => {
  const list = [ex("bench", "Bench Press", ["Chest", "Triceps"]), ex("curl", "Curl", ["Biceps"], ["Forearms"])];
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve(list) })));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  const start = new Date(Date.now() - 864e5);
  const at = start.toISOString();
  await db.workouts.put({ id: "w1", started_at: at, ended_at: new Date(start.getTime() + 45 * 60e3).toISOString(), notes: "Push day", routine_id: null });
  await db.workout_exercises.bulkPut([
    { id: "we1", workout_id: "w1", exercise_id: "bench", position: 0 },
    { id: "we2", workout_id: "w1", exercise_id: "curl", position: 1 },
  ]);
  await db.sets.bulkPut([
    // Bench: a warm-up and three working sets. Curl: one working set.
    { id: "s0", workout_exercise_id: "we1", set_no: 1, reps: 10, weight: 20, is_warmup: true, rir: null, completed_at: at },
    { id: "s1", workout_exercise_id: "we1", set_no: 2, reps: 5, weight: 60, is_warmup: false, rir: null, completed_at: at },
    { id: "s2", workout_exercise_id: "we1", set_no: 3, reps: 5, weight: 60, is_warmup: false, rir: null, completed_at: at },
    { id: "s3", workout_exercise_id: "we1", set_no: 4, reps: 5, weight: 60, is_warmup: false, rir: null, completed_at: at },
    { id: "s4", workout_exercise_id: "we2", set_no: 1, reps: 10, weight: 12, is_warmup: false, rir: null, completed_at: at },
  ]);
});

async function open() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <WorkoutDetailPage params={Promise.resolve({ id: "w1" })} />
      </Suspense>,
    );
  });
  await screen.findByRole("button", { name: "More options" });
}

function stat(label: string) {
  return screen.getByText(label, { exact: true, selector: "p" }).nextElementSibling?.textContent;
}

describe("workout detail: header", () => {
  it("has no plain Edit link; the three-dots menu holds Edit and Save as routine", async () => {
    await open();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    const more = screen.getByRole("button", { name: "More options" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // 44px tap target.
    expect(more.className).toContain("size-11");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Save as routine" })).toBeTruthy();
  });

  it("gives the body maps an explicit width so the stats column cannot collapse (Safari)", async () => {
    await open();
    const stats = screen.getByTestId("detail-stats");
    expect(stats.className).toContain("min-w-[7rem]");
    expect(stats.parentElement!.className).toContain("max-content");
    const map = stats.previousElementSibling!.querySelector("span.block")!;
    expect(map.className).toContain("h-48");
    expect(map.className).toContain("w-24");
    for (const v of ["Duration", "Volume", "Sets"]) {
      expect(screen.getByText(v, { exact: true, selector: "p" }).nextElementSibling!.className).toContain("whitespace-nowrap");
    }
  });

  it("Edit from the menu closes the menu and shows a primary Done button in the header", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    expect(screen.queryByRole("menuitem", { name: "Save as routine" })).toBeNull();
    const done = screen.getByRole("button", { name: "Done" });
    expect(done.closest("header")).not.toBeNull();
    for (const c of ["btn-primary", "min-h-11"]) expect(done.className).toContain(c);
    const card = screen.getByRole("region", { name: "Bench Press" });
    expect(within(card).getAllByRole("textbox")).toHaveLength(8);
    // While editing the menu offers no second Edit.
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Save as routine" })).toBeTruthy();
    fireEvent.click(done);
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(within(card).queryAllByRole("textbox")).toHaveLength(0);
  });

  it("an edit made before Done is saved and shown after", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    const card = screen.getByRole("region", { name: "Curl" });
    const [, reps] = within(card).getAllByRole("textbox");
    fireEvent.change(reps, { target: { value: "12" } });
    fireEvent.blur(reps);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(async () => expect((await db.sets.get("s4"))?.reps).toBe(12));
    expect(await within(card).findByText("12kg × 12")).toBeTruthy();
    expect((await db.outbox.toArray()).some((o) => o.table === "sets")).toBe(true);
  });

  it("Save as routine still opens the sheet", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as routine" }));
    expect(screen.queryByRole("menuitem", { name: "Save as routine" })).toBeNull();
    expect(await screen.findByDisplayValue("Push day")).toBeTruthy();
  });
});

describe("workout detail: options menu", () => {
  const dots = () => screen.getByRole("button", { name: "More options" });

  it("opens as a floating popover with Edit, Save as routine and Delete workout, and no divider", async () => {
    await open();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(dots().getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(dots());
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Edit", "Save as routine", "Delete workout"]);
    for (const c of ["absolute", "w-52", "rounded-2xl", "bg-surface", "border-border", "shadow-md", "p-1.5"]) expect(menu.className).toContain(c);
    for (const i of within(menu).getAllByRole("menuitem")) {
      expect(i.className).toContain("min-h-11");
      expect(i.className).toContain("gap-3");
      expect(i.querySelector("svg")).not.toBeNull();
    }
    expect(within(menu).getByRole("menuitem", { name: "Delete workout" }).className).toContain("text-bad");
    expect(menu.querySelector("hr, [class*='border-t']")).toBeNull();
    expect(dots().className).toContain("bg-surface-2");
    // Focus moves to the first item.
    expect(document.activeElement).toBe(within(menu).getByRole("menuitem", { name: "Edit" }));
  });

  it("is inside the header, so it cannot push the content below (position checked in e2e)", async () => {
    await open();
    const date = screen.getByText(/\d{4}.*·/);
    const parentBefore = date.previousElementSibling;
    fireEvent.click(dots());
    // The menu lives inside the header button wrapper, not between the header and the date.
    expect(date.previousElementSibling).toBe(parentBefore);
    expect(screen.getByRole("menu").closest("header")).not.toBeNull();
  });

  it("toggles on the dots button and returns focus to it", async () => {
    await open();
    fireEvent.click(dots());
    fireEvent.click(dots());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(dots());
    expect(dots().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape with focus back on the button, and on an outside tap", async () => {
    await open();
    fireEvent.click(dots());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(dots());
    fireEvent.click(dots());
    fireEvent.pointerDown(screen.getByRole("heading", { name: "Exercises" }));
    expect(screen.queryByRole("menu")).toBeNull();
    // A tap inside the menu does not close it by itself.
    fireEvent.click(dots());
    fireEvent.pointerDown(screen.getByRole("menu"));
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("choosing Save as routine closes the menu and opens the sheet", async () => {
    await open();
    fireEvent.click(dots());
    fireEvent.click(screen.getByRole("menuitem", { name: "Save as routine" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByPlaceholderText("Routine name")).toBeTruthy();
  });
});

describe("workout detail: summary", () => {
  it("shows Duration, Volume, Sets and Records in that order, counting working sets", async () => {
    await open();
    const labels = ["Duration", "Volume", "Sets", "Records"].map((l) => screen.getByText(l, { exact: true, selector: "p" }));
    for (let i = 1; i < labels.length; i++) {
      expect(labels[i - 1].compareDocumentPosition(labels[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(stat("Duration")).toBe("45m");
    expect(stat("Sets")).toBe("4");
    expect(stat("Records")).toBe("0");
  });

  it("counts warm-up-only cards in Sets and has no vs last time line", async () => {
    await db.sets.bulkPut([{ id: "s4", workout_exercise_id: "we2", set_no: 1, reps: 10, weight: 12, is_warmup: true, rir: null, completed_at: new Date().toISOString() }]);
    await open();
    await screen.findByRole("heading", { name: "Exercises" });
    // A card of only warm-ups still counts its sets, like the card caption.
    expect(stat("Sets")).toBe("4");
    expect(screen.queryByText(/last time/i)).toBeNull();
  });

  it("has no Muscles worked chip row, and the stats sit beside the body maps", async () => {
    await open();
    expect(screen.queryByText("Muscles worked")).toBeNull();
    expect(screen.queryByRole("list", { name: "Muscles worked" })).toBeNull();
    const front = screen.getByText("Front", { exact: true });
    const sets = screen.getByText("Sets", { exact: true, selector: "p" });
    expect(front.closest(".grid")).toBe(sets.closest(".grid"));
  });
});

describe("workout detail: muscle charts", () => {
  it("sit after the exercises, bar chart first, and are the last section of the page", async () => {
    await open();
    const split = await screen.findByRole("heading", { name: "Muscle split" });
    const overview = screen.getByRole("heading", { name: "Muscle overview" });
    const exercises = screen.getByRole("heading", { name: "Exercises" });
    const after = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(exercises, split)).toBe(true);
    expect(after(split, overview)).toBe(true);
    // The chart card is the last thing on the page: the bottom Delete button moved into the menu.
    const card = screen.getByRole("group", { name: "Chart measure" }).parentElement!;
    expect(card.nextElementSibling).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete workout" })).toBeNull();
  });

  it("uses the catalogue's primary and secondary muscles and the workout totals", async () => {
    await open();
    const primary = await screen.findByRole("list", { name: "Primary muscles" });
    // Bench 3 x 60 x 5 = 900 kg on chest and triceps; curl 1 x 12 x 10 = 120 kg on biceps.
    expect(within(primary).getAllByRole("listitem").map((li) => li.querySelector("p")!.textContent)).toEqual(["Chest", "Triceps", "Biceps"]);
    expect(within(screen.getByRole("list", { name: "Secondary muscles" })).getByText("0.5 sets")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Total sets/ }).textContent).toBe("Total sets4");
    expect(screen.getByRole("button", { name: /Total volume/ }).textContent).toBe("Total volume1,020kg");
    fireEvent.click(screen.getByRole("button", { name: /^Forearms:/ }));
    expect(screen.getByText("Secondary")).toBeTruthy();
    expect(screen.getByText("Curl", { selector: "span" })).toBeTruthy();
  });
});
