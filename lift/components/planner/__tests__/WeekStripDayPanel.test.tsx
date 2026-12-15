// @vitest-environment jsdom
// Day box layout on Home: header, icon-tile rows (Routine, Reminder), then a button footer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { createRoutine } from "@/lib/routines";
import { getDay, markGymDay, moveDay, planDay, skipDay } from "@/lib/planner";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
const notify = vi.hoisted(() => ({ state: "on" as "on" | "off" }));
vi.mock("@/lib/push/client", () => ({
  pushAvailable: () => true,
  currentPushState: async () => notify.state,
}));

import { WeekStrip } from "@/components/planner/WeekStrip";

// "Today" is Wednesday 14 Oct 2026; the week is Mon 12 .. Sun 18.
const NOW = new Date(2026, 9, 14, 12, 0, 0);
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const IDX: Record<string, number> = { [WED]: 2, [THU]: 3, [FRI]: 4 };

let pushId = "";
let legsId = "";

beforeEach(async () => {
  notify.state = "on";
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
  pushId = await createRoutine({ name: "Push", exercises: [{ exercise_id: "bench" }, { exercise_id: "ohp" }] });
  legsId = await createRoutine({ name: "Legs", exercises: [{ exercise_id: "squat" }] });
});

afterEach(() => {
  vi.useRealTimers();
});

const dayButtons = () => within(screen.getByRole("list")).getAllByRole("button");

async function openDay(key: string) {
  render(<WeekStrip />);
  await waitFor(() => expect(dayButtons()).toHaveLength(7));
  fireEvent.click(dayButtons()[IDX[key]]);
}

/** The element order of the given nodes in the document. */
function inOrder(...els: Element[]) {
  for (let i = 1; i < els.length; i++) {
    expect(els[i - 1].compareDocumentPosition(els[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

describe("Day box with a planned routine", () => {
  it("shows the routine as the title, then Change routine, the reminder row, then a Move day and Clear day footer", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    const routineBtn = await screen.findByRole("button", { name: "Change routine" });
    expect(routineBtn).toHaveClass("min-h-[52px]", "border-t", "justify-between");
    const paths = [...routineBtn.querySelectorAll("svg path")].map((p) => p.getAttribute("d"));
    expect(paths).toEqual(["M4 8h13l-3-3M20 16H7l3 3", "M9 6l6 6-6 6"]);
    const tile = routineBtn.querySelector("svg")!.parentElement!;
    expect(tile).toHaveClass("size-9", "rounded-xl", "bg-surface-2", "text-muted");
    expect(routineBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(within(routineBtn).getByText("Change routine")).toHaveClass("font-semibold");
    const title = screen.getByText("Push");
    expect(title).toHaveClass("text-lg", "font-bold");
    const sub = screen.getByText(/ · 2 exercises$/);
    expect(sub).toHaveClass("text-muted");
    expect(sub.textContent).toMatch(/^[^·]+ · 2 exercises$/);
    expect(screen.queryByText("Choose what you will train")).toBeNull();
    const edit = await screen.findByRole("button", { name: /^Reminder/ });
    expect(edit).toHaveClass("min-h-[52px]", "border-t");
    expect(edit).toHaveTextContent(/Reminder\s*(6:00 pm|18:00)/);
    expect(edit.querySelector("svg")).toHaveAttribute("stroke-linecap", "round");
    expect(edit.querySelector("svg")!.parentElement).toHaveClass("size-9", "rounded-xl", "bg-surface-2", "text-muted");
    const move = screen.getByRole("button", { name: "Move day" });
    const clear = screen.getByRole("button", { name: "Clear this day" });
    expect(clear).toHaveTextContent("Clear day");
    expect(clear).toHaveClass("text-bad");
    // Footer: ghost buttons, side by side in one padded grid, 44px+ tall.
    for (const b of [move, clear]) {
      expect(b.querySelector("svg")).toBeNull();
      expect(b).toHaveClass("min-h-11", "btn-ghost");
      expect(b.parentElement).toBe(move.parentElement);
    }
    expect(move.parentElement).toHaveClass("grid", "auto-cols-fr", "gap-2", "border-t", "px-4", "pb-4", "pt-3");
    inOrder(title, routineBtn, edit, move, clear);
    // The old labels are gone.
    for (const old of ["Change", "Move", "Clear"]) expect(screen.queryByRole("button", { name: old })).toBeNull();
  });

  it("Clear day clears the day", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: "Clear this day" }));
    await waitFor(async () => expect(await getDay(WED)).toBeUndefined());
  });

  it("The Reminder row in the day box sets this day's reminder", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: /^Reminder/ }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "07:15" } });
    await waitFor(async () => expect((await getDay(WED))?.reminder_time).toBe("07:15"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: /^Reminder/ })).toBeInTheDocument();
  });

  it("tapping the Routine row opens the card, with the reminder row still there", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    // It loads after the box does (reminders and push state): wait for it before opening the card.
    await screen.findByRole("button", { name: /^Reminder/ });
    fireEvent.click(await screen.findByRole("button", { name: /^(Change routine|Routine)/ }));
    const card = screen.getByRole("dialog", { name: "Select a routine" });
    // Same reminder row, not a remount: it does not blink out while the card is open.
    expect(screen.getByRole("button", { name: /^Reminder/ })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: /^Legs/ }));
    await waitFor(async () => expect(await getDay(WED)).toMatchObject({ routine_id: legsId }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the card lists each routine with its exercise count and ticks the current pick", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: /^(Change routine|Routine)/ }));
    const card = screen.getByRole("dialog", { name: "Select a routine" });
    const push = within(card).getByRole("button", { name: /^Push/ });
    const legs = within(card).getByRole("button", { name: /^Legs/ });
    expect(within(push).getByText("2 exercises")).toHaveClass("text-muted");
    expect(within(legs).getByText("1 exercise")).toHaveClass("text-muted");
    expect(push).toHaveAttribute("aria-current", "true");
    expect(push.querySelector("svg")).not.toBeNull();
    expect(legs).not.toHaveAttribute("aria-current");
    expect(legs.querySelector("svg")).toBeNull();
    expect(card.closest("[data-testid=routine-backdrop]")).toHaveClass("fixed", "bg-black/40");
  });

  it("tapping the backdrop closes the card without changing the plan", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: /^(Change routine|Routine)/ }));
    // A tap inside the card does not close it.
    fireEvent.click(screen.getByRole("dialog", { name: "Select a routine" }));
    expect(screen.getByRole("dialog", { name: "Select a routine" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("routine-backdrop"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await getDay(WED)).toMatchObject({ routine_id: pushId });
  });

  it("focus moves into the card (current pick) and returns to the Routine row on close", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    const row = await screen.findByRole("button", { name: /^(Change routine|Routine)/ });
    fireEvent.click(row);
    const card = screen.getByRole("dialog", { name: "Select a routine" });
    expect(within(card).getByRole("button", { name: /^Push/ })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: /^(Change routine|Routine)/ })).toHaveFocus());
  });

  it("focus goes to the first routine when nothing is picked, and back after picking", async () => {
    await markGymDay(THU);
    await openDay(THU);
    fireEvent.click(await screen.findByRole("button", { name: /^(Change routine|Routine)/ }));
    const card = screen.getByRole("dialog", { name: "Select a routine" });
    expect(within(card).getAllByRole("button")[0]).toHaveFocus();
    fireEvent.click(within(card).getByRole("button", { name: /^Legs/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /^(Change routine|Routine)/ })).toHaveFocus());
  });

  it("Escape closes the card without changing the plan", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: /^(Change routine|Routine)/ }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await getDay(WED)).toMatchObject({ routine_id: pushId });
  });

  it("an empty day shows the muted hint, no tick in the card, and no native select", async () => {
    await markGymDay(THU);
    await openDay(THU);
    const row = await screen.findByRole("button", { name: /^(Change routine|Routine)/ });
    expect(within(row).getByText("Choose what you will train")).toHaveClass("text-muted");
    expect(within(row).queryByText("Select a routine")).toBeNull();
    expect(row.querySelector("svg path")).toHaveAttribute("d", "M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11");
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(row);
    const card = screen.getByRole("dialog", { name: "Select a routine" });
    expect(card.querySelector("[aria-current]")).toBeNull();
    expect(card.querySelector("svg")).toBeNull();
  });

  it("an open time picker stays open while the routine card opens and closes", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: /^Reminder/ }));
    fireEvent.click(screen.getByRole("button", { name: /^(Change routine|Routine)/ }));
    expect(screen.getByLabelText("Reminder time for this day")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByLabelText("Reminder time for this day")).toBeInTheDocument();
  });

  it("Move day hides the reminder row while picking a day", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    await screen.findByRole("button", { name: /^Reminder/ });
    fireEvent.click(screen.getByRole("button", { name: "Move day" }));
    expect(screen.getByText("Move to which day?")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Reminder/ })).toBeNull();
  });

  it("has no reminder row while notifications are off", async () => {
    notify.state = "off";
    await planDay(WED, pushId);
    await openDay(WED);
    await screen.findByRole("button", { name: "Move day" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/^Reminder/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reminder/ })).toBeNull();
  });
});

describe("Day box for other states", () => {
  it("skipped: shows the reason, an Undo and Clear day, and no reminder", async () => {
    await planDay(WED, pushId);
    await skipDay(WED, "sore");
    await openDay(WED);
    expect(await screen.findByText(/Skipped · Sore/)).toBeInTheDocument();
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.querySelector("svg")).toBeNull();
    expect(undo.parentElement).toBe(screen.getByRole("button", { name: "Clear this day" }).parentElement);
    const clear = screen.getByRole("button", { name: "Clear this day" });
    inOrder(undo, clear);
    expect(screen.queryByRole("button", { name: "Change routine" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move day" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reminder/ })).toBeNull();
    fireEvent.click(undo);
    await waitFor(async () => expect(await getDay(WED)).toMatchObject({ status: "planned" }));
  });

  it("moved: shows where it went, Undo and Clear day", async () => {
    await planDay(WED, pushId);
    await moveDay(WED, FRI);
    await openDay(WED);
    expect(await screen.findByText(/^Moved to /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear this day" })).toHaveTextContent("Clear day");
  });

  it("empty planned day: the Routine row, then the reminder row, then a plain Remove from plan", async () => {
    await markGymDay(THU);
    await openDay(THU);
    const picker = await screen.findByRole("button", { name: /^Routine/ });
    const edit = await screen.findByRole("button", { name: /^Reminder/ });
    const remove = screen.getByRole("button", { name: "Remove from plan" });
    inOrder(picker, edit, remove);
    expect(edit).toHaveClass("border-t");
    expect(remove).toHaveClass("text-bad", "min-h-11", "btn-ghost");
    expect(remove.querySelector("svg")).toBeNull();
    expect(remove.parentElement).toHaveClass("border-t", "px-4", "pb-4", "pt-3");
    expect(remove.parentElement!.children).toHaveLength(1);
    // Header: date label as the title, "No routine yet" under it.
    expect(screen.getByText("No routine yet")).toHaveClass("text-[13px]", "text-muted");
    expect(screen.getByText(/^Thursday/)).toHaveClass("text-lg", "font-bold");
    expect(screen.queryByText(/gym day/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear this day" })).toBeNull();
    fireEvent.click(remove);
    await waitFor(async () => expect(await getDay(THU)).toBeUndefined());
  });
});
