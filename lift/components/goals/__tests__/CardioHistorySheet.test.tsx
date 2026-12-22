// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CardioHistorySheet } from "@/components/goals/CardioHistorySheet";
import type { WorkoutLite } from "@/lib/progress";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const bike = (date: string, sec: number): WorkoutLite => ({
  id: date, started_at: new Date(date + "T09:00:00").toISOString(), ended_at: null, notes: null, volume: 0, setCount: 1,
  exercises: [{ exercise_id: "Bicycling", sets: [{ reps: 0, weight: 0, duration_sec: sec }] }],
});

function open(workouts: WorkoutLite[] = [], goal = 150) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 19, 12) });
  const onClose = vi.fn();
  render(<CardioHistorySheet goal={goal} workouts={workouts} weekStart={1} onClose={onClose} />);
  return onClose;
}

describe("CardioHistorySheet", () => {
  it("shows the title, subtitle and the 1, 3, 6 and 12 month ranges, starting on 3 months", () => {
    open();
    expect(screen.getByRole("heading", { name: "Cardio" })).toBeInTheDocument();
    expect(screen.getByText("Minutes per week · goal 150")).toBeInTheDocument();
    const select = screen.getByRole("combobox", { name: "Range" }) as HTMLSelectElement;
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["1 Month", "3 Months", "6 Months", "1 Year"]);
    expect(select.value).toBe("3m");
    expect(screen.getAllByRole("button", { name: /min/ })).toHaveLength(13);
    fireEvent.change(select, { target: { value: "1m" } });
    expect(screen.getAllByRole("button", { name: /min/ })).toHaveLength(5);
  });

  it("has two stat tiles and no avg tile or recent weeks list", () => {
    // Mon 14 Dec: 160 min (met). This week (Mon 14 Dec to Sun 20 Dec) has 40 min.
    open([bike("2026-12-07", 9600), bike("2026-12-15", 2400)]);
    expect(screen.getByText("1 of 12")).toBeInTheDocument();
    expect(screen.getByText("weeks hit")).toBeInTheDocument();
    expect(screen.getByText("40")).toBeInTheDocument();
    expect(screen.getByText("this week")).toBeInTheDocument();
    expect(screen.queryByText(/avg/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Recent weeks" })).not.toBeInTheDocument();
  });

  it("starts the readout on this week and a tapped bar updates it", () => {
    open([bike("2026-12-07", 9600), bike("2026-12-15", 2400)]);
    const readout = screen.getByTestId("cardio-readout");
    expect(readout).toHaveTextContent("14-20 Dec: 40 min");
    fireEvent.click(screen.getByRole("button", { name: "7-13 Dec: 160 min, met" }));
    expect(readout).toHaveTextContent("7-13 Dec: 160 min");
    fireEvent.click(screen.getByRole("button", { name: "30 Nov - 6 Dec: 0 min, missed" }));
    expect(readout).toHaveTextContent("30 Nov - 6 Dec: 0 min");
  });

  it("switching the range goes back to this week", () => {
    open();
    fireEvent.click(screen.getAllByRole("button", { name: /missed/ })[0]);
    fireEvent.change(screen.getByRole("combobox", { name: "Range" }), { target: { value: "6m" } });
    expect(screen.getByTestId("cardio-readout")).toHaveTextContent("14-20 Dec: 0 min");
  });

  it("labels the goal line and keeps a wide goal inside the chart", () => {
    open([], 1500);
    const label = screen.getByText("Goal 1500");
    const svg = label.closest("svg")!;
    const x = Number(label.getAttribute("x"));
    // About 6 units per character of a 10px bold label must fit inside the 335 wide viewBox.
    expect(x + "Goal 1500".length * 6).toBeLessThanOrEqual(Number(svg.getAttribute("viewBox")!.split(" ")[2]));
    expect(screen.getByLabelText("Key")).toHaveTextContent("MetMissedGoal");
  });

  it("closes with the close button and with Escape", () => {
    const onClose = open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
