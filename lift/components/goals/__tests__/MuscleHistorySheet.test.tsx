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

describe("MuscleHistorySheet", () => {
  it("offers the Progress ranges 1, 3, 6 and 12 months, starting on 3 months", () => {
    open();
    const select = screen.getByRole("combobox", { name: "Range" }) as HTMLSelectElement;
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["1 Month", "3 Months", "6 Months", "1 Year"]);
    expect(select.value).toBe("3m");
    // 13 weeks, one bar each
    expect(screen.getAllByRole("button", { name: /sets/ })).toHaveLength(13);
    fireEvent.change(select, { target: { value: "1y" } });
    expect(screen.getAllByRole("button", { name: /sets/ })).toHaveLength(52);
    fireEvent.change(select, { target: { value: "1m" } });
    expect(screen.getAllByRole("button", { name: /sets/ })).toHaveLength(5);
  });

  it("shows the summary numbers with this week's planned sets", () => {
    open({ planned: 4, workouts: [wk("2026-12-15", 7), wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByText("1 of 12")).toBeInTheDocument();
    expect(screen.getByText("weeks hit")).toBeInTheDocument();
    expect(screen.getByText("1.5")).toBeInTheDocument();
    expect(screen.getByText("+4")).toBeInTheDocument();
    expect(screen.getByText("this week")).toBeInTheDocument();
  });

  it("labels bars and the list with each week's start and end date", () => {
    open({ planned: 4, workouts: [wk("2026-12-08", 12), wk("2026-12-01", 6)] });
    expect(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 4 planned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "30 Nov - 6 Dec: 6 sets, missed" })).toBeInTheDocument();
    const items = within(screen.getByRole("list", { name: "Recent weeks" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("7-13 Dec12 setsMet");
    expect(items[1]).toHaveTextContent("30 Nov - 6 Dec6 sets5 short");
  });

  it("shows the tapped week in the readout, and this week by default", () => {
    open({ planned: 2, workouts: [wk("2026-12-08", 12)] });
    const readout = screen.getByTestId("muscle-readout");
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
    fireEvent.click(screen.getByRole("button", { name: "7-13 Dec: 12 sets, met" }));
    expect(readout).toHaveTextContent("7-13 Dec: 12 sets");
    fireEvent.keyDown(screen.getByRole("button", { name: "14-20 Dec: 0 sets, 2 planned" }), { key: "Enter" });
    expect(readout).toHaveTextContent("14-20 Dec: 0 sets + 2 planned");
  });

  it("shows dashes and no list when there is no completed week yet, and closes from the backdrop", () => {
    const onClose = open({ workouts: [] });
    fireEvent.change(screen.getByRole("combobox", { name: "Range" }), { target: { value: "1m" } });
    expect(screen.getAllByText("0 of 4")).toHaveLength(1);
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalled();
  });
});
