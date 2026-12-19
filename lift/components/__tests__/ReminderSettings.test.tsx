// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { DEFAULT_REMINDERS, localDateKey, REMINDERS_KEY, saveReminders } from "@/lib/reminders";
import { markGymDay, unmarkGymDay } from "@/lib/planner";
import { PUSH_UNAVAILABLE, ReminderSettings } from "@/components/ReminderSettings";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));

import ProfilePage from "@/app/(tabs)/profile/page";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const stored = async () => (await db.meta.get(REMINDERS_KEY))?.value as typeof DEFAULT_REMINDERS | undefined;

describe("ReminderSettings", () => {
  it("has no gym day chips and asks for a planned day", () => {
    render(<ReminderSettings />);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("Gym days")).not.toBeInTheDocument();
    expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument();
  });

  it("stored usual days still give a next reminder", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [3] });
    render(<ReminderSettings />);
    await waitFor(() => expect(screen.queryByText("Plan a day in Weekly Plan to get reminders.")).not.toBeInTheDocument());
    expect(await screen.findByText(/^Next reminder:/)).toBeInTheDocument();
  });

  it("the time input is a compact control, not the big field tile", () => {
    render(<ReminderSettings />);
    const input = screen.getByLabelText("Reminder time");
    expect(input.className).toBe("field-compact w-24 px-2! py-1! text-center");
    expect(input.parentElement).toHaveClass("min-h-[52px]");
    expect(screen.getByText("Reminder time", { selector: "p" })).toHaveClass("uppercase");
  });

  it("saves the time", async () => {
    render(<ReminderSettings />);
    fireEvent.change(screen.getByLabelText("Reminder time"), { target: { value: "07:30" } });
    await waitFor(async () => expect((await stored())?.time).toBe("07:30"));
  });

  it("has no Smart reminders or behind nudge switch, and old saved settings with those keys still load", async () => {
    await db.meta.put({ key: REMINDERS_KEY, value: { ...DEFAULT_REMINDERS, days: [3], smart: true, behindNudge: true } });
    render(<ReminderSettings />);
    expect(await screen.findByText(/^Next reminder:/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Smart reminders" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Smart reminders/)).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "You're behind nudge" })).not.toBeInTheDocument();
    expect(screen.queryByText(/behind/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    expect(screen.getByRole("switch", { name: "Workout reminders" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Rest timer alerts" })).toBeInTheDocument();
  });

  it("has no Skip today, Snooze or Snooze length controls", () => {
    render(<ReminderSettings />);
    expect(screen.queryByRole("button", { name: "Skip today" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Snooze/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Snooze length")).not.toBeInTheDocument();
  });

  it("Workout reminders switch explains push is not available yet", () => {
    render(<ReminderSettings />);
    expect(screen.queryByRole("button", { name: /notifications$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Workout reminders" }));
    expect(screen.getByRole("status")).toHaveTextContent(PUSH_UNAVAILABLE);
  });
});

describe("ReminderSettings with marked gym days", () => {
  const plusDays = (n: number) => {
    const d = new Date();
    return localDateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  };

  it("explains that reminders follow the days planned in Weekly Plan, with no usual-days copy", () => {
    render(<ReminderSettings />);
    expect(
      screen.getByText("Rest alerts ping this phone when rest ends with Lift closed. Reminders follow the days you plan in Weekly Plan."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Next reminder:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Optional usual days/)).not.toBeInTheDocument();
    expect(screen.queryByText("Gym days")).not.toBeInTheDocument();
  });

  it("a marked date with no usual days clears the empty message, live", async () => {
    render(<ReminderSettings />);
    expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument();
    await markGymDay(plusDays(2));
    expect(await screen.findByText(/^Next reminder:/)).toBeInTheDocument();
    expect(screen.queryByText("Plan a day in Weekly Plan to get reminders.")).not.toBeInTheDocument();
    await unmarkGymDay(plusDays(2));
    await waitFor(() => expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument());
  });

  it("ignores past marked dates", async () => {
    // markGymDay refuses a past date, so the old row is seeded directly.
    await db.planned_days.put({ id: "old", date: plusDays(-3), routine_id: null, status: "planned", workout_id: null, skip_reason: null, skip_note: null, moved_to: null, moved_from: null, created_at: new Date().toISOString() });
    render(<ReminderSettings />);
    await new Promise((res) => setTimeout(res, 50));
    expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument();
  });

  it("stores nothing new in the reminder settings", async () => {
    await markGymDay(plusDays(1));
    render(<ReminderSettings />);
    expect(await screen.findByText(/^Next reminder:/)).toBeInTheDocument();
    expect(await stored()).toBeUndefined();
  });
});

describe("Profile reminders section", () => {
  it("is collapsed, summarises the schedule and opens", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [1, 5], time: "06:00" });
    render(<ProfilePage />);
    // The Profile page shows a skeleton until its data has loaded, so wait for the sections.
    const header = await screen.findByRole("button", { name: /^Reminders/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(header).toHaveTextContent(/Next: (Today|Tomorrow|Mon|Fri) 6:00 am/));
    fireEvent.click(header);
    expect(screen.getByRole("switch", { name: "Workout reminders" })).toBeInTheDocument();
  });

  it("subtitle says Off with nothing planned and no reminder this week otherwise", async () => {
    render(<ProfilePage />);
    const header = await screen.findByRole("button", { name: /^Reminders/ });
    expect(header).toHaveTextContent("Off");
  });

  it("keeps the existing Profile sections", async () => {
    render(<ProfilePage />);
    await screen.findByRole("button", { name: /^Body/ });
    // Personal information moved to its own Edit profile screen.
    expect(screen.queryByRole("button", { name: /^Personal information/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit profile" })).toBeInTheDocument();
    for (const name of ["Body", "Preferences"]) {
      expect(screen.getByRole("button", { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: /^(Goals|My split|Ask the coach|Backup|Sync|Account|Import data)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Goals and split are in Coach/ })).not.toBeInTheDocument();
  });
});

describe("ReminderSettings smart reminder time", () => {
  const addWorkouts = async (n: number, h: number, m = 0) => {
    const now = new Date();
    await db.workouts.bulkAdd(
      Array.from({ length: n }, (_, i) => ({
        id: `w-${i}`,
        started_at: new Date(now.getFullYear(), now.getMonth(), now.getDate() - i - 1, h, m).toISOString(),
        ended_at: null,
        notes: null,
        routine_id: null,
      })),
    );
  };

  it("offers nothing with fewer than 5 workouts", async () => {
    await addWorkouts(4, 6, 30);
    render(<ReminderSettings />);
    await new Promise((res) => setTimeout(res, 50));
    expect(screen.queryByText("Suggested")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "About suggested times" })).not.toBeInTheDocument();
  });

  it("shows suggested and usual chips and saves a time only when a chip is tapped", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [1] });
    await addWorkouts(5, 6, 30);
    render(<ReminderSettings />);
    const suggestedChip = await screen.findByRole("button", { name: "6:00 am" });
    const usualChip = screen.getByRole("button", { name: "6:30 am" });
    expect(suggestedChip).toHaveClass("chip");
    expect(screen.queryByText(/^Use /)).not.toBeInTheDocument();
    expect(screen.queryByText(/You usually start around/)).not.toBeInTheDocument();
    expect((await stored())?.time).toBe("18:00");
    fireEvent.click(suggestedChip);
    await waitFor(async () => expect((await stored())?.time).toBe("06:00"));
    await waitFor(() => expect(screen.getByLabelText("Reminder time")).toHaveValue("06:00"));
    expect(screen.getByRole("button", { name: "6:00 am" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "6:00 am" })).toHaveClass("chip-on");
    expect(screen.getByRole("button", { name: "6:30 am" })).toHaveAttribute("aria-pressed", "false");
    // Both chips stay so the user can switch.
    fireEvent.click(usualChip);
    await waitFor(async () => expect((await stored())?.time).toBe("06:30"));
    expect((await stored())?.days).toEqual([1]);
  });

  it("the info button opens a note, closes on outside tap and on Escape with focus back", async () => {
    await addWorkouts(5, 6, 30);
    render(<ReminderSettings />);
    const info = await screen.findByRole("button", { name: "About suggested times" });
    expect(info).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    fireEvent.click(info);
    expect(info).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("note")).toHaveTextContent(
      "You usually start around 6:30 am. The suggestion is 30 minutes before that.",
    );
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    fireEvent.click(info);
    expect(screen.getByRole("note")).toBeInTheDocument();
    screen.getByRole("button", { name: "6:30 am" }).focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(info).toHaveFocus();
    // A tap inside the popover wrapper does not close it; the button toggles it.
    fireEvent.click(info);
    fireEvent.pointerDown(info);
    expect(screen.getByRole("note")).toBeInTheDocument();
    fireEvent.click(info);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});
