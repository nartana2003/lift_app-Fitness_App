// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MuscleHistorySheet } from "@/components/goals/MuscleHistorySheet";
import type { WorkoutLite } from "@/lib/progress";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const at = (d: string) => new Date(d + "T09:00:00").toISOString();
const wk = (date: string, sets: number): WorkoutLite => ({
  id: date, started_at: at(date), ended_at: null, notes: null, volume: 0, setCount: sets,
  exercises: [{ exercise_id: "row", sets: Array.from({ length: sets }, () => ({ reps: 8, weight: 50 })) }],
});
const muscleOf = () => ["Back"];

function open(extra: { planned?: number; workouts?: WorkoutLite[]; target?: number } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 19, 12) });
  const onClose = vi.fn();
  render(<MuscleHistorySheet muscle="Back" target={extra.target ?? 11} workouts={extra.workouts ?? []} planned={extra.planned ?? 0} weekStart={1} muscleOf={muscleOf} onClose={onClose} />);
  return onClose;
}

const rows = () => within(screen.getByRole("list", { name: "Weeks" })).getAllByRole("listitem");
const pick = (label: string) => fireEvent.click(within(screen.getByRole("group", { name: "Range" })).getByRole("button", { name: label }));

describe("MuscleHistorySheet", () => {
  it("offers the Progress ranges 1, 3, 6 and 12 months as tabs, starting on 3 months", () => {
    open();
    const tabs = within(screen.getByRole("group", { name: "Range" })).getAllByRole("button");
    expect(tabs.map((b) => b.textContent)).toEqual(["1M", "3M", "6M", "1Y"]);
    expect(tabs.map((b) => b.getAttribute("aria-label"))).toEqual(["1 Month", "3 Months", "6 Months", "1 Year"]);
    expect(screen.getByRole("button", { name: "3 Months" })).toHaveAttribute("aria-pressed", "true");
    // 13 weeks, one row each
    expect(rows()).toHaveLength(13);
    pick("1 Year");
    expect(rows()).toHaveLength(52);
    expect(screen.getByRole("button", { name: "1 Year" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "3 Months" })).toHaveAttribute("aria-pressed", "false");
    pick("1 Month");
    expect(rows()).toHaveLength(5);
  });

  it("shows the summary numbers with this week's planned sets", () => {
    open({ planned: 4, workouts: [wk("2026-12-15", 7), wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByText("1 of 12")).toBeInTheDocument();
    expect(screen.getByText("weeks hit")).toBeInTheDocument();
    expect(screen.getByText("1.5")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("this week")).toBeInTheDocument();
  });

  it("lists weeks newest first as compact rows with this week on top", () => {
    open({ planned: 4, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    const [cur, last, prev] = rows();
    expect(cur).toHaveAccessibleName("14-20 Dec: 0 sets, 4 planned");
    expect(cur).toHaveTextContent("This week0/11");
    expect(last).toHaveAccessibleName("7-13 Dec: 12 sets, met");
    expect(last).toHaveTextContent("7-13 Dec12/11");
    expect(prev).toHaveAccessibleName("30 Nov - 6 Dec: 6 sets, missed");
    expect(prev).toHaveTextContent("30 Nov - 6 Dec6/11");
  });

  it("fills met weeks black and missed weeks grey, and draws this week's planned sets hatched up to the goal", () => {
    open({ planned: 20, workouts: [wk("2026-12-15", 3), wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    const fill = (li: HTMLElement) => li.querySelector(".rounded-full > .left-0") as HTMLElement;
    const [cur, met, missed] = rows();
    expect(fill(met)).toHaveClass("bg-accent");
    expect(fill(met).style.width).toBe("100%");
    expect(fill(missed)).toHaveClass("bg-muted");
    // This week stays grey even past the goal; only the 8 sets left under the goal of 11 are hatched.
    expect(fill(cur)).toHaveClass("bg-muted");
    const hatch = cur.querySelector("[style*='repeating-linear-gradient']") as HTMLElement;
    expect(hatch.style.width).toBe(`${(8 / 11) * 100}%`);
    expect(missed.querySelector("[style*='repeating-linear-gradient']")).toBeNull();
  });

  it("shows dashes when there is no completed week yet, and closes from the backdrop", () => {
    const onClose = open({ workouts: [] });
    pick("1 Month");
    expect(screen.getAllByText("0 of 4")).toHaveLength(1);
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalled();
  });

  it("closes with Escape and the Close button", () => {
    const onClose = open({ workouts: [] });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
