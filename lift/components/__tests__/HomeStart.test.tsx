// @vitest-environment jsdom
// Issue #4: Start Workout on Home offers the user's routines.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { createRoutine } from "@/lib/routines";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push, back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/planner/WeekStrip", () => ({ WeekStrip: () => <div>Week strip stub</div> }));
vi.mock("@/components/HistoryList", () => ({ HistoryList: () => <div>History stub</div> }));

import Home from "@/app/(tabs)/page";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

beforeEach(async () => {
  push.mockReset();
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("Home Start Workout", () => {
  it("starts an empty workout straight away when there are no routines", async () => {
    render(<Home />);
    // The button waits for the first read of the active workout.
    fireEvent.click(await screen.findByRole("button", { name: "Start Workout" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    const active = await db.active.get("active");
    expect(active?.routine_id).toBeNull();
    expect(active?.exercises).toHaveLength(0);
  });

  it("lists the routines and starts the chosen one", async () => {
    const id = await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench", target_sets: 4 }] });
    await createRoutine({ name: "Pull day", exercises: [{ exercise_id: "row" }] });
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start Workout" });
    await waitFor(() => expect(db.routines.count()).resolves.toBe(2));
    fireEvent.click(start);
    const list = await screen.findByRole("group", { name: "Start from" });
    expect(list).toHaveTextContent("Empty workout");
    expect(list).toHaveTextContent("Or start a routine");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "Routine" }));
    expect(screen.getByRole("option", { name: /^Pull day/ })).toBeInTheDocument();
    expect(await db.active.get("active")).toBeUndefined();

    fireEvent.click(screen.getByRole("option", { name: /^Push day/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start routine" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    const active = await db.active.get("active");
    expect(active?.routine_id).toBe(id);
    expect(active?.name).toBe("Push day");
    expect(active?.exercises.map((e) => e.exercise_id)).toEqual(["bench"]);
  });

  it("still starts an empty workout from the list", async () => {
    await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    render(<Home />);
    await waitFor(() => expect(db.routines.count()).resolves.toBe(1));
    // let the live query deliver the routine to the component before clicking
    await act(() => new Promise((r) => setTimeout(r, 100)));
    fireEvent.click(await screen.findByRole("button", { name: "Start Workout" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Empty workout/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    expect((await db.active.get("active"))?.routine_id).toBeNull();
  });

  it("shows Workout in progress instead when a workout is in progress", async () => {
    await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    await db.active.put({ key: "active", id: "w1", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] });
    render(<Home />);
    expect(await screen.findByRole("link", { name: "Workout in progress" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start Workout" })).not.toBeInTheDocument();
  });

  it("renders the button as a floating pill with a play icon", async () => {
    render(<Home />);
    const button = await screen.findByRole("button", { name: "Start Workout" });
    expect(button).toHaveClass("rounded-full");
    expect(button).not.toHaveClass("w-full");
    expect(button.querySelector("svg")).not.toBeNull();
    const float = button.parentElement!;
    expect(float).toHaveClass("fixed", "z-30");
    expect(float.className).toContain("bottom-[calc(");
  });

  it("floats the Workout in progress link the same way", async () => {
    await db.active.put({ key: "active", id: "w1", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] });
    render(<Home />);
    const link = await screen.findByRole("link", { name: "Workout in progress" });
    expect(link).toHaveClass("rounded-full");
    expect(link.parentElement).toHaveClass("fixed", "z-30");
    expect(link).toHaveAttribute("href", "/workout");
  });

  it("opens the routine list in the floating stack above the button", async () => {
    await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    render(<Home />);
    await waitFor(() => expect(db.routines.count()).resolves.toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    const start = await screen.findByRole("button", { name: "Start Workout" });
    fireEvent.click(start);
    const list = await screen.findByRole("group", { name: "Start from" });
    expect(list.parentElement).toBe(start.parentElement);
  });

  it("leaves catch-up copies out of the Start Routine list", async () => {
    await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    await createRoutine({ name: "Push day + catch up", source: "ai", favorite: false, exercises: [{ exercise_id: "bench" }] });
    render(<Home />);
    await waitFor(() => expect(db.routines.count()).resolves.toBe(2));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    fireEvent.click(await screen.findByRole("button", { name: "Start Workout" }));
    const list = await screen.findByRole("group", { name: "Start from" });
    fireEvent.click(within(list).getByRole("combobox", { name: "Routine" }));
    expect(within(list).getByRole("option", { name: /^Push day/ })).toBeInTheDocument();
    expect(within(list).queryByRole("option", { name: /catch up/ })).not.toBeInTheDocument();
  });

  async function openMenu() {
    await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }, { exercise_id: "row" }] });
    await createRoutine({ name: "Solo day", exercises: [{ exercise_id: "bench" }] });
    render(<Home />);
    await waitFor(() => expect(db.routines.count()).resolves.toBe(2));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    const start = await screen.findByRole("button", { name: "Start Workout" });
    fireEvent.click(start);
    await screen.findByRole("group", { name: "Start from" });
    return start;
  }

  it("shows the exercise count under each routine, singular for one", async () => {
    await openMenu();
    fireEvent.click(screen.getByRole("combobox", { name: "Routine" }));
    expect(screen.getByRole("option", { name: /^Push day/ })).toHaveTextContent("2 exercises");
    expect(screen.getByRole("option", { name: /^Solo day/ })).toHaveTextContent("1 exercise");
    expect(screen.getByRole("option", { name: /^Solo day/ })).not.toHaveTextContent("1 exercises");
    expect(screen.getByText("Add exercises as you go")).toBeInTheDocument();
  });

  it("closes the menu when the backdrop is tapped", async () => {
    const start = await openMenu();
    expect(start).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Close start menu" }));
    expect(screen.queryByRole("group", { name: "Start from" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close start menu" })).not.toBeInTheDocument();
    expect(start).toHaveAttribute("aria-expanded", "false");
    expect(await db.active.get("active")).toBeUndefined();
  });

  it("closes the menu on Escape", async () => {
    await openMenu();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("group", { name: "Start from" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Start from" })).not.toBeInTheDocument();
  });

  it("shows a muted placeholder and a disabled Start routine until one is chosen", async () => {
    await openMenu();
    const field = screen.getByRole("combobox", { name: "Routine" });
    expect(field).toHaveAttribute("aria-haspopup", "listbox");
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(field).toHaveTextContent("Select a routine");
    const go = screen.getByRole("button", { name: "Start routine" });
    expect(go).toBeDisabled();
    expect(go).toHaveClass("btn-primary");
    fireEvent.click(go);
    expect(push).not.toHaveBeenCalled();
    expect(await db.active.get("active")).toBeUndefined();

    fireEvent.click(field);
    expect(field).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("listbox");
    expect(field).toHaveAttribute("aria-controls", list.id);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.click(screen.getByRole("option", { name: /^Solo day/ }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field).toHaveTextContent("Solo day");
    expect(go).toBeEnabled();
    fireEvent.click(field);
    expect(screen.getByRole("option", { name: /^Solo day/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: /^Push day/ })).toHaveAttribute("aria-selected", "false");
  });

  it("chooses with the arrow keys and Enter, then starts it", async () => {
    await openMenu();
    const field = screen.getByRole("combobox", { name: "Routine" });
    expect(field).not.toHaveAttribute("aria-controls");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(field).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
    expect(field).toHaveAttribute("aria-activedescendant", options[0].id);
    // Down, Down, Up, Up, Down from the first row ends on the second (clamped at both ends).
    const seq: [string, number][] = [["ArrowDown", 1], ["ArrowDown", 1], ["ArrowUp", 0], ["ArrowUp", 0], ["ArrowDown", 1]];
    for (const [key, idx] of seq) {
      fireEvent.keyDown(field, { key });
      expect(field).toHaveAttribute("aria-activedescendant", options[idx].id);
    }
    const name = options[1].querySelector("span span")!.textContent!;
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field).toHaveTextContent(name);
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Start routine" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    expect((await db.active.get("active"))?.name).toBe(name);
  });

  it("jumps with Home and End and closes on Tab", async () => {
    await openMenu();
    const field = screen.getByRole("combobox", { name: "Routine" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    fireEvent.keyDown(field, { key: "End" });
    expect(field).toHaveAttribute("aria-activedescendant", options[1].id);
    fireEvent.keyDown(field, { key: "Home" });
    expect(field).toHaveAttribute("aria-activedescendant", options[0].id);
    fireEvent.keyDown(field, { key: "Tab" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute("aria-controls");
    expect(field).not.toHaveAttribute("aria-activedescendant");
    expect(field).toHaveTextContent("Select a routine");
  });

  it("returns focus to the field after a click pick and after Escape", async () => {
    await openMenu();
    const field = screen.getByRole("combobox", { name: "Routine" });
    fireEvent.click(field);
    const option = screen.getAllByRole("option")[0];
    option.focus();
    fireEvent.click(option);
    expect(field).toHaveFocus();
    fireEvent.click(field);
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field).toHaveFocus();
  });

  it("opens upward when there is no room below, downward otherwise, and clamps the height", async () => {
    await openMenu();
    const field = screen.getByRole("combobox", { name: "Routine" });
    const rectAt = (top: number, bottom: number) =>
      vi.spyOn(field, "getBoundingClientRect").mockReturnValue({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    const inner = window.innerHeight;
    try {
      window.innerHeight = 800;
      rectAt(600, 650); // below = 800-650-96 = 54, above = 592: upward, max 224
      fireEvent.click(field);
      let list = screen.getByRole("listbox");
      expect(list).toHaveClass("bottom-full");
      expect(list.style.maxHeight).toBe("224px");
      fireEvent.click(field);

      rectAt(100, 150); // below = 554: downward, max 224
      fireEvent.click(field);
      list = screen.getByRole("listbox");
      expect(list).toHaveClass("top-full");
      expect(list.style.maxHeight).toBe("224px");
      fireEvent.click(field);

      rectAt(150, 200); // below = 504 (down); shrink the viewport to 400: below = 104 < 224, above = 142: up, max 134
      window.innerHeight = 400;
      fireEvent.click(field);
      list = screen.getByRole("listbox");
      expect(list).toHaveClass("bottom-full");
      expect(list.style.maxHeight).toBe("134px");
      fireEvent.click(field);

      rectAt(10, 60); // tiny room both ways: floor of 120px
      window.innerHeight = 200;
      fireEvent.click(field);
      expect(screen.getByRole("listbox").style.maxHeight).toBe("120px");
    } finally {
      window.innerHeight = inner;
    }
  });

  it("closes the list on the first Escape and the card on the second", async () => {
    await openMenu();
    fireEvent.click(screen.getByRole("combobox", { name: "Routine" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Start from" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Start from" })).not.toBeInTheDocument();
  });

  it("keeps the list scrollable and unclipped for many routines", async () => {
    for (let i = 1; i <= 12; i++) await createRoutine({ name: `Routine ${i}`, exercises: [{ exercise_id: "bench" }] });
    render(<Home />);
    await waitFor(() => expect(db.routines.count()).resolves.toBe(12));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    fireEvent.click(await screen.findByRole("button", { name: "Start Workout" }));
    fireEvent.click(await screen.findByRole("combobox", { name: "Routine" }));
    const list = screen.getByRole("listbox");
    expect(screen.getAllByRole("option")).toHaveLength(12);
    expect(list).toHaveClass("overflow-y-auto");
    expect(list.style.maxHeight).toBe("224px");
    const card = screen.getByRole("group", { name: "Start from" });
    expect(card.className).not.toMatch(/overflow|max-h/);
  });

  it("places Start Workout below Weekly Snapshot (issue #24)", async () => {
    render(<Home />);
    const button = await screen.findByRole("button", { name: "Start Workout" });
    const heading = screen.getByRole("heading", { name: "Weekly Snapshot" });
    expect(heading.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("starts the routine planned for today directly (issue #24)", async () => {
    const { planDay, dayKey } = await import("@/lib/planner");
    const id = await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    await createRoutine({ name: "Pull day", exercises: [{ exercise_id: "row" }] });
    await planDay(dayKey(new Date()), id);
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start workout Push day" });
    expect(screen.queryByText(/Planned today/)).not.toBeInTheDocument();
    fireEvent.click(start);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    expect((await db.active.get("active"))?.routine_id).toBe(id);
  });

  it("shows Start workout and today's routine name on two lines, keeping the play icon and pill", async () => {
    const { planDay, dayKey } = await import("@/lib/planner");
    const long = "Upper body push with a very long routine name that will not fit";
    const id = await createRoutine({ name: long, exercises: [{ exercise_id: "bench" }] });
    await planDay(dayKey(new Date()), id);
    render(<Home />);
    const start = await screen.findByRole("button", { name: `Start workout ${long}` });
    const action = within(start).getByText("Start workout");
    const name = within(start).getByText(long);
    expect(action).toHaveClass("font-semibold");
    expect(name).toHaveClass("truncate", "opacity-70", "text-sm");
    expect(action.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(action.parentElement).toBe(name.parentElement);
    expect(action.parentElement).toHaveClass("flex-col");
    expect(start).toHaveClass("btn-primary", "rounded-full");
    expect(start.querySelector("svg")).not.toBeNull();
    expect(start.parentElement).toHaveClass("fixed", "z-30");
    expect(screen.queryByRole("button", { name: "Start Workout" })).not.toBeInTheDocument();
  });

  it("keeps a single Start Workout line when nothing is planned today", async () => {
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start Workout" });
    expect(start).not.toHaveAttribute("aria-label");
    expect(start.textContent).toBe("Start Workout");
    expect(start.querySelector(".truncate")).toBeNull();
  });

  it("shows Weekly Snapshot as a heading above the stats card, not inside it", async () => {
    render(<Home />);
    const heading = await screen.findByRole("heading", { name: "Weekly Snapshot" });
    expect(heading).toHaveClass("text-lg", "font-bold", "mb-2");
    const card = heading.nextElementSibling!;
    expect(card).toHaveClass("card");
    expect(card.querySelector("h2")).toBeNull();
    expect(card).toHaveClass("grid-cols-[repeat(3,minmax(0,1fr))]", "text-center");
    expect(card.children).toHaveLength(3);
    expect(card).toHaveTextContent("workouts");
  });

  it("shows no change against an empty last week (issue #24)", async () => {
    render(<Home />);
    expect(await screen.findAllByLabelText("No change from last week")).toHaveLength(3);
  });
  // Bug: "Start Workout shows Workout in progress when I hit it sometimes". Starting
  // writes the active row before /workout opens; the live query then flipped
  // the button to the Resume link mid-start.
  const settle = () => act(() => new Promise((r) => setTimeout(r, 100)));

  it("keeps Start Workout while an empty workout starts, with no Resume flash", async () => {
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start Workout" });
    fireEvent.click(start);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    expect(await db.active.get("active")).toBeDefined();
    await settle();
    expect(screen.queryByRole("link", { name: "Workout in progress" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start Workout" })).toBeDisabled();
  });

  it("ignores a double tap on Start Workout: one start, one navigation", async () => {
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start Workout" });
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(await db.active.count()).toBe(1);
  });

  it("keeps the planned routine button and asks nothing on a double tap", async () => {
    render(<ConfirmDialogHost />);
    const { planDay, dayKey } = await import("@/lib/planner");
    const id = await createRoutine({ name: "Push day", exercises: [{ exercise_id: "bench" }] });
    await planDay(dayKey(new Date()), id);
    render(<Home />);
    const start = await screen.findByRole("button", { name: "Start workout Push day" });
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect((await db.active.get("active"))?.routine_id).toBe(id);
    expect(screen.queryByRole("link", { name: "Workout in progress" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start workout Push day" })).toBeDisabled();
  });

  it("keeps the menu and Start while a routine from the menu starts, and ignores a second tap", async () => {
    render(<ConfirmDialogHost />);
    await openMenu();
    fireEvent.click(screen.getByRole("combobox", { name: "Routine" }));
    fireEvent.click(screen.getByRole("option", { name: /^Push day/ }));
    const go = screen.getByRole("button", { name: "Start routine" });
    fireEvent.click(go);
    fireEvent.click(go);
    fireEvent.click(screen.getByRole("button", { name: /^Empty workout/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workout"));
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect((await db.active.get("active"))?.name).toBe("Push day");
    expect(screen.queryByRole("link", { name: "Workout in progress" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start Workout" })).toBeDisabled();
    expect(go).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Routine" })).toBeDisabled();
  });

  it("does not offer Start before it knows whether a workout is in progress", async () => {
    await db.active.put({ key: "active", id: "w1", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] });
    render(<Home />);
    expect(screen.queryByRole("button", { name: "Start Workout" })).not.toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Workout in progress" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start Workout" })).not.toBeInTheDocument();
  });

  it("shows Resume and stays on Home when the user keeps a workout started elsewhere", async () => {
    render(<ConfirmDialogHost />);
    await openMenu();
    const other = { key: "active" as const, id: "w-other", started_at: new Date().toISOString(), routine_id: null, name: null, exercises: [] };
    fireEvent.click(screen.getByRole("combobox", { name: "Routine" }));
    fireEvent.click(screen.getByRole("option", { name: /^Push day/ }));
    await act(async () => {
      const put = db.active.put(other);
      fireEvent.click(screen.getByRole("button", { name: "Start routine" }));
      await put;
    });
    const dialog = await screen.findByRole("alertdialog", { name: "Discard your workout in progress?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(await screen.findByRole("link", { name: "Workout in progress" })).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    expect((await db.active.get("active"))?.id).toBe("w-other");
  });

  it("shows Start again once the workout is finished or deleted", async () => {
    const { finishWorkout, discardWorkout, startWorkout } = await import("@/lib/workout");
    await startWorkout();
    render(<Home />);
    expect(await screen.findByRole("link", { name: "Workout in progress" })).toBeInTheDocument();
    await act(() => finishWorkout().then(() => undefined));
    expect(await screen.findByRole("button", { name: "Start Workout" })).toBeEnabled();
    await act(() => startWorkout().then(() => undefined));
    expect(await screen.findByRole("link", { name: "Workout in progress" })).toBeInTheDocument();
    await act(() => discardWorkout());
    expect(await screen.findByRole("button", { name: "Start Workout" })).toBeEnabled();
  });
});
