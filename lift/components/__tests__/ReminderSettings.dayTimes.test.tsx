// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { DEFAULT_REMINDERS, REMINDERS_KEY, saveReminders } from "@/lib/reminders";
import { ReminderSettings } from "@/components/ReminderSettings";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));

// The full suite runs about 190 test files at once; give the async waits room.
configure({ asyncUtilTimeout: 5000 });

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const stored = async () => (await db.meta.get(REMINDERS_KEY))?.value as typeof DEFAULT_REMINDERS | undefined;

describe("Profile > Reminders: time for each day", () => {
  it("is hidden until stored usual days exist (they can no longer be picked here)", async () => {
    render(<ReminderSettings />);
    expect(screen.queryByText("Time for each day")).not.toBeInTheDocument();
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3] });
    expect(await screen.findByText("Time for each day")).toBeInTheDocument();
  });

  it("lists only the picked days, each showing the default time", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3, 4] });
    render(<ReminderSettings />);
    fireEvent.click(await screen.findByText("Time for each day"));
    const wed = screen.getByLabelText("Time on Wed") as HTMLInputElement;
    expect(wed.value).toBe("18:00");
    expect((screen.getByLabelText("Time on Thu") as HTMLInputElement).value).toBe("18:00");
    expect(screen.queryByLabelText("Time on Fri")).not.toBeInTheDocument();
  });

  it("Wednesday 06:00 and Thursday 17:00 are saved separately and the default stays", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3, 4] });
    render(<ReminderSettings />);
    fireEvent.click(await screen.findByText("Time for each day"));
    fireEvent.change(screen.getByLabelText("Time on Wed"), { target: { value: "06:00" } });
    fireEvent.change(screen.getByLabelText("Time on Thu"), { target: { value: "17:00" } });
    await waitFor(async () => expect((await stored())?.dayTimes).toEqual({ 3: "06:00", 4: "17:00" }));
    expect((await stored())?.time).toBe("18:00");
  });

  it("Default clears one day's own time only", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3, 4], dayTimes: { 3: "06:00", 4: "17:00" } });
    render(<ReminderSettings />);
    // Opens by itself because days already have their own time.
    const buttons = await screen.findAllByRole("button", { name: "Default" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]); // Wed comes first (Monday-first order)
    await waitFor(async () => expect((await stored())?.dayTimes).toEqual({ 4: "17:00" }));
    // The stored value lands before the input re-renders, so wait for the screen too.
    await waitFor(() => expect((screen.getByLabelText("Time on Wed") as HTMLInputElement).value).toBe("18:00"));
  });

  it("changing the default time changes only the days without their own time", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3, 4], dayTimes: { 3: "06:00" } });
    render(<ReminderSettings />);
    fireEvent.change(await screen.findByLabelText("Reminder time"), { target: { value: "19:00" } });
    await waitFor(async () => expect((await stored())?.time).toBe("19:00"));
    expect((await screen.findByLabelText("Time on Wed") as HTMLInputElement).value).toBe("06:00");
    await waitFor(() => expect((screen.getByLabelText("Time on Thu") as HTMLInputElement).value).toBe("19:00"));
  });

  it("stored usual days and their times are kept untouched (no chips to change them)", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3, 4], dayTimes: { 3: "06:00", 4: "17:00" } });
    render(<ReminderSettings />);
    await screen.findByText("Time for each day");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(await stored()).toMatchObject({ days: [3, 4], dayTimes: { 3: "06:00", 4: "17:00" } });
  });

  it("opens by itself when some day already has its own time", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3], dayTimes: { 3: "06:00" } });
    render(<ReminderSettings />);
    expect(await screen.findByLabelText("Time on Wed")).toBeInTheDocument();
  });

  it("the existing controls still work with the new section present", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [5] });
    render(<ReminderSettings />);
    await screen.findByText("Time for each day");
    fireEvent.change(screen.getByLabelText("Reminder time"), { target: { value: "07:30" } });
    await waitFor(async () => expect(await stored()).toMatchObject({ days: [5], time: "07:30", dayTimes: {} }));
    expect(screen.queryByText("Plan a day in Weekly Plan to get reminders.")).not.toBeInTheDocument();
  });
});
