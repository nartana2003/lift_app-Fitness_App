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

const bars = () => screen.getAllByRole("button", { name: /sets/ });
const pick = (label: string) => fireEvent.click(within(screen.getByRole("group", { name: "Range" })).getByRole("button", { name: label }));

describe("MuscleHistorySheet", () => {
  it("offers the Progress ranges 1, 3, 6 and 12 months as tabs, starting on 3 months", () => {
    open();
    const tabs = within(screen.getByRole("group", { name: "Range" })).getAllByRole("button");
    expect(tabs.map((b) => b.textContent)).toEqual(["1M", "3M", "6M", "1Y"]);
    expect(tabs.map((b) => b.getAttribute("aria-label"))).toEqual(["1 Month", "3 Months", "6 Months", "1 Year"]);
    expect(screen.getByRole("button", { name: "3 Months" })).toHaveAttribute("aria-pressed", "true");
    // 13 weeks, one bar each
    expect(bars()).toHaveLength(13);
    pick("1 Year");
    expect(bars()).toHaveLength(52);
    expect(screen.getByRole("button", { name: "1 Year" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "3 Months" })).toHaveAttribute("aria-pressed", "false");
    pick("1 Month");
    expect(bars()).toHaveLength(5);
  });

  it("shows the summary numbers on one line with this week's planned sets", () => {
    open({ planned: 4, workouts: [wk("2026-12-15", 7), wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByText("1 of 12")).toBeInTheDocument();
    expect(screen.getByText("weeks hit")).toBeInTheDocument();
    expect(screen.getByText("1.5")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("this week")).toBeInTheDocument();
  });

  it("labels each bar with the week's start and end date, and has no key or week list", () => {
    open({ planned: 4, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 4 planned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "30 Nov - 6 Dec: 6 sets, missed" })).toBeInTheDocument();
    expect(screen.getByText("Black weeks hit the goal, grey missed, striped is planned.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Key")).not.toBeInTheDocument();
  });

  it("fills met weeks black and missed weeks grey, keeps a faint stub for empty weeks and hatches planned sets", () => {
    open({ planned: 3, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    const fill = (name: string) => screen.getByRole("button", { name }).querySelector("rect[rx='2']") as SVGRectElement;
    expect(fill("7-13 Dec: 12 sets, met")).toHaveClass("fill-accent");
    expect(fill("30 Nov - 6 Dec: 6 sets, missed")).toHaveClass("fill-muted");
    expect(fill("30 Nov - 6 Dec: 6 sets, missed")).toHaveAttribute("opacity", "1");
    expect(fill("23-29 Nov: 0 sets, missed")).toHaveAttribute("opacity", "0.35");
    expect(fill("23-29 Nov: 0 sets, missed")).toHaveAttribute("height", "2");
    expect(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 3 planned" }).querySelector("rect[fill='url(#mh-hatch)']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }).querySelector("rect[fill='url(#mh-hatch)']")).toBeNull();
    expect(screen.getByText("Goal 11")).toBeInTheDocument();
    expect(screen.getByText("This wk")).toBeInTheDocument();
  });

  it("shows the tapped week in the readout, and this week by default", () => {
    open({ planned: 2, workouts: [wk("2026-12-08", 12)] });
    const readout = screen.getByTestId("muscle-readout");
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
    fireEvent.click(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }));
    expect(readout).toHaveTextContent("7-13 Dec: 12 sets");
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 2 planned" }), { key: "Enter" });
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
    // Changing the range goes back to this week.
    fireEvent.click(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }));
    pick("1 Month");
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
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
