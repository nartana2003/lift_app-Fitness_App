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
  it("no suggestion with 4 workouts, shows once a 5th arrives", async () => {
    await seed(4, 7, 30);
    render(<ReminderSettings />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/You usually start around/)).not.toBeInTheDocument();
    await db.workouts.add(row("w9", new Date(2026, 9, 20, 7, 30)));
    expect(await screen.findByRole("button", { name: "Use 7:00 am" })).toBeInTheDocument();
    expect(screen.getByText(/You usually start around/)).toHaveTextContent("You usually start around 7:30 am");
  });

  it("a 00:10 usual start leads to 23:40 the evening before", async () => {
    await seed(5, 0, 10);
    render(<ReminderSettings />);
    expect(await screen.findByRole("button", { name: "Use 11:40 pm" })).toBeInTheDocument();
    expect(screen.getByText(/You usually start around/)).toHaveTextContent("12:10 am");
  });

  it("only the 10 most recent workouts count", async () => {
    // 10 recent workouts at 18:00 outweigh 8 older ones at 06:00.
    await db.workouts.bulkAdd([
      ...Array.from({ length: 8 }, (_, i) => row(`o${i}`, new Date(2026, 8, 1 + i, 6, 0))),
      ...Array.from({ length: 10 }, (_, i) => row(`n${i}`, new Date(2026, 9, 1 + i, 18, 0))),
    ]);
    render(<ReminderSettings />);
    expect(await screen.findByRole("button", { name: "Use 5:30 pm" })).toBeInTheDocument();
  });

  it("Gym days chips are gone", async () => {
    render(<ReminderSettings />);
    expect(screen.queryByText("Gym days")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("Use changes only the time, keeps other settings, hides suggestion; double click safe", async () => {
    await seed(6, 6, 45);
    await saveReminders({ ...DEFAULT_REMINDERS, days: [1, 3], dayTimes: { 1: "07:00" }, snoozeMin: 30 });
    render(<ReminderSettings />);
    const use = await screen.findByRole("button", { name: "Use 6:15 am" });
    fireEvent.click(use);
    fireEvent.click(use);
    await waitFor(async () => expect((await stored())?.time).toBe("06:15"));
    expect(await stored()).toMatchObject({ days: [1, 3], dayTimes: { 1: "07:00" }, snoozeMin: 30 });
    await waitFor(() => expect(screen.queryByText(/You usually start around/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("Reminder time")).toHaveValue("06:15");
  });

  it("suggestion returns if the user edits the time away again", async () => {
    await seed(5, 8, 0);
    render(<ReminderSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Use 7:30 am" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use 7:30 am" })).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Reminder time"), { target: { value: "09:15" } });
    expect(await screen.findByRole("button", { name: "Use 7:30 am" })).toBeInTheDocument();
  });

  it("rendering the suggestion never writes settings", async () => {
    await seed(5, 8, 0);
    render(<ReminderSettings />);
    await screen.findByRole("button", { name: "Use 7:30 am" });
    expect(await stored()).toBeUndefined();
  });
});
