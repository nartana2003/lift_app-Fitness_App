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
    expect(await screen.findByText(/Next reminder/)).toBeInTheDocument();
  });

  it("the time input is a compact control, not the big field tile", () => {
    render(<ReminderSettings />);
    const input = screen.getByLabelText("Reminder time");
    expect(input.className).toBe("field-compact w-24 px-2! py-1! text-center");
    expect(input.closest("label")).toHaveClass("min-h-[52px]");
  });

  it("saves the time", async () => {
    render(<ReminderSettings />);
    fireEvent.change(screen.getByLabelText("Reminder time"), { target: { value: "07:30" } });
    await waitFor(async () => expect((await stored())?.time).toBe("07:30"));
  });

  it("has no Smart reminders or behind nudge switch, and old saved settings with those keys still load", async () => {
    await db.meta.put({ key: REMINDERS_KEY, value: { ...DEFAULT_REMINDERS, days: [3], smart: true, behindNudge: true } });
    render(<ReminderSettings />);
    expect(await screen.findByText(/Next reminder/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Smart reminders" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Smart reminders/)).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "You're behind nudge" })).not.toBeInTheDocument();
    expect(screen.queryByText(/behind/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: "Rest timer alerts" })).toBeInTheDocument();
  });

  it("has no Skip today, Snooze or Snooze length controls", () => {
    render(<ReminderSettings />);
    expect(screen.queryByRole("button", { name: "Skip today" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Snooze/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Snooze length")).not.toBeInTheDocument();
  });

  it("Enable notifications explains push is not available yet", () => {
    render(<ReminderSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Enable notifications" }));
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
    expect(screen.getByText("Reminders follow the days you plan in Weekly Plan.")).toBeInTheDocument();
    expect(screen.queryByText(/Optional usual days/)).not.toBeInTheDocument();
    expect(screen.queryByText("Gym days")).not.toBeInTheDocument();
  });

  it("shows the next reminder from a marked date with no usual days, live", async () => {
    render(<ReminderSettings />);
    expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument();
    await markGymDay(plusDays(2));
    await waitFor(() => expect(screen.getByText(/Next reminder/)).toBeInTheDocument());
    expect(screen.queryByText("Plan a day in Weekly Plan to get reminders.")).not.toBeInTheDocument();
    await unmarkGymDay(plusDays(2));
    await waitFor(() => expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument());
  });

  it("ignores past marked dates", async () => {
    await markGymDay(plusDays(-3));
    render(<ReminderSettings />);
    await new Promise((res) => setTimeout(res, 50));
    expect(screen.getByText("Plan a day in Weekly Plan to get reminders.")).toBeInTheDocument();
  });

  it("stores nothing new in the reminder settings", async () => {
    await markGymDay(plusDays(1));
    render(<ReminderSettings />);
    await waitFor(() => expect(screen.getByText(/Next reminder/)).toBeInTheDocument());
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
    await waitFor(() => expect(header).toHaveTextContent("Mon, Fri at 6:00 am"));
    fireEvent.click(header);
    expect(screen.getByRole("button", { name: "Enable notifications" })).toBeInTheDocument();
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
    expect(screen.queryByText(/You usually start around/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Use / })).not.toBeInTheDocument();
  });

  it("suggests the usual start time and saves it only when tapped", async () => {
    await saveReminders({ ...DEFAULT_REMINDERS, days: [1] });
    await addWorkouts(5, 6, 30);
    render(<ReminderSettings />);
    const use = await screen.findByRole("button", { name: "Use 6:00 am" });
    // Compact pill with an invisible 44px hit area (not a tall oval).
    expect(use.className).toContain("rounded-full");
    expect(use.className).toContain("py-1.5");
    expect(use.className).toContain("whitespace-nowrap");
    // Same fixed width as the time field above, text centered.
    expect(use.className).toContain("w-24");
    expect(use.className).toContain("text-center");
    expect(screen.getByText("6:30 am")).toHaveClass("whitespace-nowrap");
    expect(use.className).toContain("before:-inset-y-1.5");
    expect(use.className).not.toContain("min-h-11");
    expect(screen.getByText(/You usually start around/)).toHaveTextContent("6:30 am");
    // Showing the suggestion does not change the saved time.
    expect((await stored())?.time).toBe("18:00");
    fireEvent.click(use);
    await waitFor(async () => expect((await stored())?.time).toBe("06:00"));
    await waitFor(() => expect(screen.getByLabelText("Reminder time")).toHaveValue("06:00"));
    // Once it matches, the suggestion goes away.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use 6:00 am" })).not.toBeInTheDocument());
    expect((await stored())?.days).toEqual([1]);
  });
});
