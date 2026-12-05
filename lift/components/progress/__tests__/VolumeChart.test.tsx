// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

// jsdom has no layout, so Recharts cannot find a point under the pointer. The
// stand-in renders one button per point that fires the chart's handlers with
// that point's index, and shows the selected-point dot as an element.
type Point = { label: string; value: number };
type State = { activeTooltipIndex: number | null };
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AreaChart: ({
    data,
    children,
    onMouseMove,
    onClick,
    onMouseLeave,
    throttledEvents,
  }: {
    data: Point[];
    children: ReactNode;
    onMouseMove: (s: State) => void;
    onClick: (s: State) => void;
    onMouseLeave: () => void;
    throttledEvents?: string[];
  }) => (
    <div data-testid="chart" data-throttled={throttledEvents?.join(",")} onMouseLeave={onMouseLeave}>
      {data.map((d, i) => (
        <button key={d.label} type="button" onMouseMove={() => onMouseMove({ activeTooltipIndex: i })} onClick={() => onClick({ activeTooltipIndex: i })}>
          {`point ${i}`}
        </button>
      ))}
      <button type="button" onClick={() => onClick({ activeTooltipIndex: null })}>
        empty space
      </button>
      {children}
    </div>
  ),
  ReferenceDot: ({ x, y, fill }: { x: string; y: number; fill: string }) => <span data-testid="selected-dot" data-x={x} data-y={y} data-fill={fill} />,
  Area: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

import { VolumeChart } from "@/components/progress/VolumeChart";

// "Today" is Wednesday 14 Oct 2026 (local); the week starts Monday.
const NOW = new Date(2026, 9, 14, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

// One 30-minute workout of `volume` kg.
const w = (iso: string, volume: number) => ({ started_at: iso, ended_at: new Date(Date.parse(iso) + 30 * 60e3).toISOString(), volume });

// This week: 2 workouts, 300 kg, 60 min. Two weeks ago: 1 workout, 1000 kg, 30 min.
const WORKOUTS = [w("2026-10-12T10:00:00", 100), w("2026-10-14T09:00:00", 200), w("2026-09-29T10:00:00", 1000)];
const THIS_WEEK = "12 Oct - 18 Oct";
const TWO_WEEKS_AGO = "28 Sept - 4 Oct";

const readout = () => screen.getByTestId("chart-readout");
const dot = () => screen.getByTestId("selected-dot");
const show = () => render(<VolumeChart workouts={WORKOUTS as never} unit="kg" weekStart={1} />);

describe("VolumeChart readout", () => {
  it("defaults to the current week for Volume, Workouts and Duration, never the range total", () => {
    show();
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout()).toHaveTextContent("300 kg");
    expect(readout()).not.toHaveTextContent("1.3k");
    expect(dot()).toHaveAttribute("data-x", THIS_WEEK);
    expect(dot()).toHaveAttribute("data-y", "300");

    fireEvent.click(screen.getByRole("button", { name: "Workouts" }));
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout().querySelector(".text-2xl")).toHaveTextContent(/^2$/);
    expect(dot()).toHaveAttribute("data-y", "2");

    fireEvent.click(screen.getByRole("button", { name: "Duration" }));
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout()).toHaveTextContent("1h");
    expect(dot()).toHaveAttribute("data-y", "60");
  });

  it("shows a clicked point's week and keeps it after the pointer leaves", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "point 2" }));
    expect(readout()).toHaveTextContent(TWO_WEEKS_AGO);
    expect(readout()).toHaveTextContent("1k kg");
    expect(dot()).toHaveAttribute("data-x", TWO_WEEKS_AGO);
    expect(dot()).toHaveAttribute("data-fill", "#111111");

    fireEvent.mouseLeave(screen.getByTestId("chart"));
    expect(readout()).toHaveTextContent(TWO_WEEKS_AGO);
    expect(readout()).toHaveTextContent("1k kg");
    expect(dot()).toHaveAttribute("data-x", TWO_WEEKS_AGO);
  });

  it("previews a hovered point, then goes back to the selected point, not a total", () => {
    show();
    fireEvent.mouseMove(screen.getByRole("button", { name: "point 2" }));
    expect(readout()).toHaveTextContent(TWO_WEEKS_AGO);
    // The dot stays on the selected point while hovering.
    expect(dot()).toHaveAttribute("data-x", THIS_WEEK);

    fireEvent.mouseLeave(screen.getByTestId("chart"));
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout()).toHaveTextContent("300 kg");
  });

  it("does not throttle mousemove, so a click reads the point under the pointer", () => {
    show();
    const throttled = screen.getByTestId("chart").getAttribute("data-throttled")!.split(",");
    expect(throttled).not.toContain("mousemove");
    expect(throttled).toContain("touchmove");
  });

  it("keeps the selection when a click lands on no point", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "point 2" }));
    fireEvent.click(screen.getByRole("button", { name: "empty space" }));
    expect(readout()).toHaveTextContent(TWO_WEEKS_AGO);
  });

  it("goes back to the current week after switching metric", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "point 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Workouts" }));
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(dot()).toHaveAttribute("data-x", THIS_WEEK);
  });

  it("goes back to the current week after switching range", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "point 2" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "3m" } });
    expect(screen.getAllByRole("button", { name: /^point / })).toHaveLength(13);
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout()).toHaveTextContent("300 kg");
    expect(dot()).toHaveAttribute("data-x", THIS_WEEK);
  });

  it("shows the current week at zero with no workouts", () => {
    render(<VolumeChart workouts={[]} unit="kg" weekStart={1} />);
    expect(readout()).toHaveTextContent(THIS_WEEK);
    expect(readout()).toHaveTextContent("0 kg");
    expect(screen.getByText("Finish a workout to see your trend")).toBeInTheDocument();
    expect(screen.queryByTestId("selected-dot")).toBeNull();
  });
});
