// @vitest-environment jsdom
// Day box layout on Home: routine, quiet reminder row, Change routine / Move day, Clear day.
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
  it("shows name and count, then the reminder row, then Change routine and Move day, then Clear day", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    const name = await screen.findByText("Push");
    expect(name).toHaveClass("text-lg", "font-bold");
    const count = screen.getByText("2 exercises");
    expect(count).toHaveClass("text-sm", "text-muted");
    const edit = await screen.findByRole("button", { name: "Edit time" });
    const row = edit.parentElement!;
    expect(row).toHaveClass("bg-surface-2", "rounded-xl", "min-h-11");
    expect(row).not.toHaveClass("border");
    expect(row).toHaveTextContent(/Reminder\s*(6:00|18:00)/);
    expect(row.querySelector("svg")).toHaveAttribute("stroke-linecap", "round");
    const change = screen.getByRole("button", { name: "Change routine" });
    const move = screen.getByRole("button", { name: "Move day" });
    expect(change.parentElement).toBe(move.parentElement);
    expect(change.parentElement).toHaveClass("grid", "grid-cols-2");
    for (const b of [change, move]) expect(b).toHaveClass("btn-ghost", "min-h-11");
    const clear = screen.getByRole("button", { name: "Clear this day" });
    expect(clear).toHaveTextContent("Clear day");
    expect(clear).toHaveClass("text-bad", "w-full", "min-h-11");
    expect(clear).not.toHaveClass("btn-ghost");
    expect(clear).not.toHaveClass("border");
    expect(clear.querySelector("svg")).not.toBeNull();
    inOrder(name, count, row, change, move, clear);
    // The old labels are gone.
    for (const old of ["Change", "Move", "Clear"]) expect(screen.queryByRole("button", { name: old })).toBeNull();
  });

  it("Clear day clears the day", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: "Clear this day" }));
    await waitFor(async () => expect(await getDay(WED)).toBeUndefined());
  });

  it("Edit time in the day box sets this day's reminder", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: "Edit time" }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "07:15" } });
    await waitFor(async () => expect((await getDay(WED))?.reminder_time).toBe("07:15"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: "Edit time" })).toBeInTheDocument();
  });

  it("Change routine shows the picker and Cancel, with the reminder row still there", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: "Change routine" }));
    const picker = screen.getByRole("combobox", { name: "Routine" });
    // Same reminder row, not a remount: it does not blink out while switching.
    const edit = screen.getByRole("button", { name: "Edit time" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    inOrder(picker, edit, cancel);
    fireEvent.change(picker, { target: { value: legsId } });
    await waitFor(async () => expect(await getDay(WED)).toMatchObject({ routine_id: legsId }));
  });

  it("an open time picker stays open when switching to Change routine and back", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    fireEvent.click(await screen.findByRole("button", { name: "Edit time" }));
    fireEvent.click(screen.getByRole("button", { name: "Change routine" }));
    expect(screen.getByLabelText("Reminder time for this day")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Reminder time for this day")).toBeInTheDocument();
  });

  it("Move day hides the reminder row while picking a day", async () => {
    await planDay(WED, pushId);
    await openDay(WED);
    await screen.findByRole("button", { name: "Edit time" });
    fireEvent.click(screen.getByRole("button", { name: "Move day" }));
    expect(screen.getByText("Move to which day?")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit time" })).toBeNull();
  });

  it("has no reminder row while notifications are off", async () => {
    notify.state = "off";
    await planDay(WED, pushId);
    await openDay(WED);
    await screen.findByRole("button", { name: "Move day" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/^Reminder/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit time" })).toBeNull();
  });
});

describe("Day box for other states", () => {
  it("skipped: shows the reason, a full width Undo and Clear day, and no reminder", async () => {
    await planDay(WED, pushId);
    await skipDay(WED, "sore");
    await openDay(WED);
    expect(await screen.findByText(/Skipped · Sore/)).toBeInTheDocument();
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo).toHaveClass("btn-ghost", "w-full");
    const clear = screen.getByRole("button", { name: "Clear this day" });
    inOrder(undo, clear);
    expect(screen.queryByRole("button", { name: "Change routine" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move day" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit time" })).toBeNull();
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

  it("empty gym day: the routine select, then the reminder row, then a plain Remove gym day", async () => {
    await markGymDay(THU);
    await openDay(THU);
    const picker = await screen.findByRole("combobox", { name: "Routine" });
    const edit = await screen.findByRole("button", { name: "Edit time" });
    const remove = screen.getByRole("button", { name: "Remove gym day" });
    inOrder(picker, edit, remove);
    expect(edit.parentElement).toHaveClass("bg-surface-2");
    expect(remove).toHaveClass("text-bad", "w-full", "min-h-11");
    expect(remove).not.toHaveClass("btn-ghost");
    expect(remove.querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Clear this day" })).toBeNull();
    fireEvent.click(remove);
    await waitFor(async () => expect(await getDay(THU)).toBeUndefined());
  });
});
