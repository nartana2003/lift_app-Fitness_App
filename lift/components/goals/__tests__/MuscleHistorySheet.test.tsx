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
const rangeSelect = () => screen.getByRole("combobox", { name: "Range" }) as HTMLSelectElement;
const pick = (key: string) => fireEvent.change(rangeSelect(), { target: { value: key } });

describe("MuscleHistorySheet", () => {
  it("offers the Progress ranges 1, 3, 6 and 12 months in a dropdown, starting on 1 month", () => {
    open();
    expect(within(rangeSelect()).getAllByRole("option").map((o) => o.textContent)).toEqual(["1 Month", "3 Months", "6 Months", "1 Year"]);
    expect(rangeSelect().value).toBe("1m");
    // 5 weeks, one bar each
    expect(bars()).toHaveLength(5);
    pick("3m");
    expect(bars()).toHaveLength(13);
    pick("6m");
    expect(bars()).toHaveLength(26);
    pick("1y");
    expect(bars()).toHaveLength(52);
    pick("1m");
    expect(bars()).toHaveLength(5);
  });

  it("shows the summary numbers in three tiles with this week's planned sets", () => {
    open({ planned: 4, workouts: [wk("2026-12-15", 7), wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByText("1 of 4")).toBeInTheDocument();
    expect(screen.getByText("weeks hit").parentElement).toHaveClass("bg-surface-2", "rounded-xl");
    expect(screen.getByText("avg sets")).toBeInTheDocument();
    expect(screen.getByText("4.5")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("this week")).toBeInTheDocument();
    pick("3m");
    expect(screen.getByText("1 of 12")).toBeInTheDocument();
    expect(screen.getByText("1.5")).toBeInTheDocument();
  });

  it("labels each bar with the week's start and end date, and has a key but no week list", () => {
    open({ planned: 4, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 4 planned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "30 Nov - 6 Dec: 6 sets, missed" })).toBeInTheDocument();
    expect(screen.getByLabelText("Key")).toHaveTextContent("MetMissedPlannedGoal");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("Recent weeks")).not.toBeInTheDocument();
  });

  it("draws a y axis, the goal line label, black met weeks, grey missed weeks and hatched planned sets", () => {
    open({ planned: 3, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    const chart = screen.getByRole("img", { name: "Back sets per week, goal 11" });
    expect([...chart.querySelectorAll("text[text-anchor='end']")].map((t) => t.textContent)).toEqual(["0", "5", "10", "15"]);
    const fill = (name: string) => screen.getByRole("button", { name }).querySelector("rect[rx='2']") as SVGRectElement;
    expect(fill("7-13 Dec: 12 sets, met")).toHaveClass("fill-accent");
    expect(fill("30 Nov - 6 Dec: 6 sets, missed")).toHaveClass("fill-muted");
    expect(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 3 planned" }).querySelector("rect[fill='url(#mh-hatch)']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }).querySelector("rect[fill='url(#mh-hatch)']")).toBeNull();
    expect(screen.getByText("Goal 11")).toBeInTheDocument();
    expect(screen.getByText("This wk")).toBeInTheDocument();
  });

  it("uses y axis steps of 10 above 20 sets", () => {
    open({ workouts: [wk("2026-12-08", 24)] });
    const ticks = screen.getByRole("img").querySelectorAll("text[text-anchor='end']");
    expect([...ticks].map((t) => t.textContent)).toEqual(["0", "10", "20", "30"]);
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
    fireEvent.keyDown(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }), { key: " " });
    expect(readout).toHaveTextContent("7-13 Dec: 12 sets");
    // Changing the range goes back to this week.
    pick("3m");
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
  });

  it("shows zero weeks hit with no workouts, and closes from the backdrop", () => {
    const onClose = open({ workouts: [] });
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
