// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { DEFAULT_REMINDERS, REMINDERS_KEY, saveReminders } from "@/lib/reminders";
import { ReminderSettings } from "@/components/ReminderSettings";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const stored = async () => (await db.meta.get(REMINDERS_KEY))?.value as typeof DEFAULT_REMINDERS | undefined;
const row = (id: string, d: Date) => ({ id, started_at: d.toISOString(), ended_at: null, notes: null, routine_id: null });
const seed = (n: number, h: number, m = 0) =>
  db.workouts.bulkAdd(Array.from({ length: n }, (_, i) => row(`w${i}`, new Date(2026, 9, 1 + i, h, m))));

describe("ReminderSettings suggestion QA", () => {
  it("no chips with 4 workouts, shows once a 5th arrives", async () => {
    await seed(4, 7, 30);
    render(<ReminderSettings />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Suggested")).not.toBeInTheDocument();
    await db.workouts.add(row("w9", new Date(2026, 9, 20, 7, 30)));
    expect(await screen.findByRole("button", { name: "7:00 am" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "7:30 am" })).toBeInTheDocument();
    expect(screen.getByText("Suggested")).toBeInTheDocument();
  });

  it("a 00:10 usual start leads to 23:40 the evening before", async () => {
    await seed(5, 0, 10);
    render(<ReminderSettings />);
    expect(await screen.findByRole("button", { name: "11:40 pm" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "12:10 am" })).toBeInTheDocument();
  });

  it("only the 10 most recent workouts count", async () => {
    await db.workouts.bulkAdd([
      ...Array.from({ length: 8 }, (_, i) => row(`o${i}`, new Date(2026, 8, 1 + i, 6, 0))),
      ...Array.from({ length: 10 }, (_, i) => row(`n${i}`, new Date(2026, 9, 1 + i, 18, 0))),
    ]);
    render(<ReminderSettings />);
    expect(await screen.findByRole("button", { name: "5:30 pm" })).toBeInTheDocument();
  });

  it("Gym days chips are gone", async () => {
    render(<ReminderSettings />);
    expect(screen.queryByText("Gym days")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("a chip changes only the time and keeps other settings; double click safe", async () => {
    await seed(6, 6, 45);
    await saveReminders({ ...DEFAULT_REMINDERS, days: [1, 3], dayTimes: { 1: "07:00" }, snoozeMin: 30 });
    render(<ReminderSettings />);
    const chip = await screen.findByRole("button", { name: "6:15 am" });
    fireEvent.click(chip);
    fireEvent.click(chip);
    await waitFor(async () => expect((await stored())?.time).toBe("06:15"));
    expect(await stored()).toMatchObject({ days: [1, 3], dayTimes: { 1: "07:00" }, snoozeMin: 30 });
    expect(screen.getByLabelText("Reminder time")).toHaveValue("06:15");
    expect(screen.getByRole("button", { name: "6:15 am" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText(/^Next reminder:/)).toBeInTheDocument();
  });

  it("the row stays when the time already equals the suggestion", async () => {
    await seed(5, 8, 0);
    render(<ReminderSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "7:30 am" }));
    await waitFor(() => expect(screen.getByLabelText("Reminder time")).toHaveValue("07:30"));
    expect(screen.getByRole("button", { name: "7:30 am" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "8:00 am" })).toBeInTheDocument();
  });

  it("rendering the suggestion never writes settings", async () => {
    await seed(5, 8, 0);
    render(<ReminderSettings />);
    await screen.findByRole("button", { name: "7:30 am" });
    expect(await stored()).toBeUndefined();
  });
});
