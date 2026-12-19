// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db, type PlannedDayRow } from "@/lib/offline/db";
import { getDay, markGymDay, planDay, skipDay } from "@/lib/planner";
import { DEFAULT_REMINDERS, saveReminders } from "@/lib/reminders";

const push = vi.hoisted(() => ({ state: "on" as "on" | "off", available: true }));
vi.mock("@/lib/push/client", () => ({
  pushAvailable: () => push.available,
  currentPushState: async () => push.state,
}));

import { DayReminderTime } from "@/components/planner/DayReminderTime";

const WED = "2026-10-14";
const THU = "2026-10-15";

beforeEach(async () => {
  // Wednesday 14 Oct 2026: the planned dates are today or later (past dates are refused).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 14, 12, 0, 0) });
  push.state = "on";
  push.available = true;
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => {
  vi.useRealTimers();
});

async function show(date: string) {
  const row = (await getDay(date)) as PlannedDayRow;
  const view = render(<DayReminderTime date={date} row={row} />);
  return { ...view, again: async () => view.rerender(<DayReminderTime date={date} row={(await getDay(date)) as PlannedDayRow} />) };
}

describe("Weekly Plan day: reminder time", () => {
  it("shows the default time for a planned day when notifications are on", async () => {
    await markGymDay(WED);
    await show(WED);
    expect(await screen.findByText(/Reminder/)).toBeInTheDocument();
    expect(screen.getByText("6:00 pm")).toBeInTheDocument();
    expect(screen.queryByText(/this day only/)).not.toBeInTheDocument();
  });

  it("shows the weekday time from Profile when the day has none of its own", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3], dayTimes: { 3: "06:00" } });
    await markGymDay(WED);
    await show(WED);
    expect(await screen.findByText("6:00 am")).toBeInTheDocument();
    expect(screen.queryByText(/this day only/)).not.toBeInTheDocument();
  });

  it("is hidden when notifications are off or unavailable", async () => {
    await markGymDay(WED);
    push.state = "off";
    const { container, unmount } = await show(WED);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();
    push.available = false;
    const second = await show(WED);
    expect(second.container).toBeEmptyDOMElement();
  });

  it("is hidden for a day that is not planned", async () => {
    await planDay(WED, "r1");
    await skipDay(WED, "busy");
    const { container } = await show(WED);
    await new Promise((r) => setTimeout(r, 30));
    expect(container).toBeEmptyDOMElement();
  });

  it("Tapping the Reminder row sets a time for this day only, and Use default clears it", async () => {
    await markGymDay(THU);
    const view = await show(THU);
    fireEvent.click(await screen.findByRole("button", { name: /^Reminder/ }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "17:00" } });
    await waitFor(async () => expect((await getDay(THU))?.reminder_time).toBe("17:00"));
    await view.again();
    expect(await screen.findByText(/this day only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use default" }));
    await waitFor(async () => expect(((await getDay(THU)) as PlannedDayRow).reminder_time).toBeNull());
  });

  it("is a divided row: bell icon, Reminder, the time on the right and a chevron", async () => {
    await markGymDay(THU);
    await show(THU);
    const edit = await screen.findByRole("button", { name: /^Reminder/ });
    expect(edit).not.toHaveClass("chip");
    expect(edit).toHaveClass("min-h-[52px]", "border-t", "w-full");
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    const svgs = edit.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    const bell = svgs[0];
    expect(bell).toHaveAttribute("aria-hidden");
    expect(bell).toHaveAttribute("stroke-linecap", "round");
    expect(Number(bell.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(1.8);
    expect(Number(bell.getAttribute("stroke-width"))).toBeLessThanOrEqual(2.2);
    expect(edit.querySelector(".font-semibold.text-text")).toHaveTextContent("6:00 pm");
    expect(edit.querySelector("span.font-semibold:not(.text-text)")).toHaveTextContent("Reminder");
    expect(bell.parentElement).toHaveClass("size-9", "rounded-xl", "bg-surface-2", "text-muted");
    expect(svgs[1].querySelector("path")).toHaveAttribute("d", "M9 6l6 6-6 6");
  });

  it("Done closes the time picker and brings the Reminder row back", async () => {
    await markGymDay(THU);
    await show(THU);
    fireEvent.click(await screen.findByRole("button", { name: /^Reminder/ }));
    expect(screen.queryByRole("button", { name: /^Reminder/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use default" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Reminder time for this day")).toBeNull();
    expect(screen.getByRole("button", { name: /^Reminder/ })).toBeInTheDocument();
  });

  it("an invalid time is ignored", async () => {
    await markGymDay(THU);
    await show(THU);
    fireEvent.click(await screen.findByRole("button", { name: /^Reminder/ }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "" } });
    await new Promise((r) => setTimeout(r, 30));
    expect("reminder_time" in ((await getDay(THU)) as PlannedDayRow)).toBe(false);
  });
});
