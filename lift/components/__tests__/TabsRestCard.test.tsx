// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { db } from "@/lib/offline/db";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/planner/WeekStrip", () => ({ WeekStrip: () => <div>Week strip stub</div> }));
vi.mock("@/components/HistoryList", () => ({ HistoryList: () => <div>History stub</div> }));
vi.mock("@/components/SyncStatus", () => ({ SyncStatus: () => null }));

import TabsLayout from "@/app/(tabs)/layout";
import Home from "@/app/(tabs)/page";
import { startWorkout } from "@/lib/workout";
import { restTimer } from "@/lib/restTimer";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => restTimer.stop());
});

const dock = () => screen.getByText("Skip").closest("div.fixed") as HTMLElement;

describe("rest card on tab screens", () => {
  it("shows only while a timer runs, with the same controls as the workout card", () => {
    render(<TabsLayout><p>page</p></TabsLayout>);
    expect(screen.queryByText("Skip")).toBeNull();
    expect(screen.getByRole("main")).toHaveClass("pb-28");
    act(() => restTimer.start(90, "Rest"));
    expect(screen.getByText("Skip")).toBeInTheDocument();
    expect(screen.getByText("+15s")).toBeInTheDocument();
    expect(screen.getByText("−15s")).toBeInTheDocument();
    expect(dock().className).toContain("bottom-[calc(4.5rem+env(safe-area-inset-bottom))]");
    expect(screen.getByRole("main")).toHaveClass("pb-56");
  });

  it("+15s adds time and Skip hides the card", () => {
    render(<TabsLayout><p>page</p></TabsLayout>);
    act(() => restTimer.start(90, "Rest"));
    fireEvent.click(screen.getByText("+15s"));
    expect(restTimer.get()!.total).toBe(105);
    fireEvent.click(screen.getByText("Skip"));
    expect(screen.queryByText("Skip")).toBeNull();
    expect(screen.getByRole("main")).toHaveClass("pb-28");
  });

  it("shows the rest-over state with OK", () => {
    vi.useFakeTimers();
    render(<TabsLayout><p>page</p></TabsLayout>);
    act(() => restTimer.start(1, "Rest"));
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("Rest over — next set!")).toBeInTheDocument();
    fireEvent.click(screen.getByText("OK"));
    expect(screen.queryByText("OK")).toBeNull();
    vi.useRealTimers();
  });
});

describe("Home pill with the rest card", () => {
  it("moves up above the card while a timer runs and back after Skip", async () => {
    await startWorkout();
    render(<Home />);
    const link = await screen.findByRole("link", { name: "Workout in progress" });
    const box = () => link.parentElement as HTMLElement;
    expect(box().className).toContain("bottom-[calc(4.5rem+env(safe-area-inset-bottom))]");
    act(() => restTimer.start(90, "Rest"));
    expect(box().className).toContain("bottom-[calc(10rem+env(safe-area-inset-bottom))]");
    act(() => restTimer.stop());
    expect(box().className).toContain("bottom-[calc(4.5rem+env(safe-area-inset-bottom))]");
  });
});
