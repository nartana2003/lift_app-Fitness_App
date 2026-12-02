// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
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
  push.state = "on";
  push.available = true;
  await Promise.all(db.tables.map((t) => t.clear()));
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
    expect(screen.getByText(/6:00|18:00/)).toBeInTheDocument();
    expect(screen.queryByText(/this day only/)).not.toBeInTheDocument();
  });

  it("shows the weekday time from Profile when the day has none of its own", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3], dayTimes: { 3: "06:00" } });
    await markGymDay(WED);
    await show(WED);
    expect(await screen.findByText(/6:00|06:00/)).toBeInTheDocument();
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

  it("Change sets a time for this day only, and Use default clears it", async () => {
    await markGymDay(THU);
    const view = await show(THU);
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "17:00" } });
    await waitFor(async () => expect((await getDay(THU))?.reminder_time).toBe("17:00"));
    await view.again();
    expect(await screen.findByText(/this day only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use default" }));
    await waitFor(async () => expect(((await getDay(THU)) as PlannedDayRow).reminder_time).toBeNull());
  });

  it("an invalid time is ignored", async () => {
    await markGymDay(THU);
    await show(THU);
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("Reminder time for this day"), { target: { value: "" } });
    await new Promise((r) => setTimeout(r, 30));
    expect("reminder_time" in ((await getDay(THU)) as PlannedDayRow)).toBe(false);
  });
});
