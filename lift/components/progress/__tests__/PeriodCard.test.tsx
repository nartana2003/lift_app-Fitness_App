// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { useState } from "react";
import { db } from "@/lib/offline/db";
import { moveDay, planDay, skipDay } from "@/lib/planner";

vi.mock("@/lib/catalogue", () => ({
  useCatalogue: () => ({
    loading: false,
    exercises: [],
    get: (id: string) => (id === "bench" ? { id, muscle_groups: ["Chest"] } : undefined),
  }),
  loadCatalogue: async () => ({ list: [], byId: new Map() }),
}));

import { PeriodCard as Card } from "@/components/progress/PeriodCard";

function PeriodCard(props: Omit<React.ComponentProps<typeof Card>, "mode" | "onModeChange">) {
  const [mode, setMode] = useState<"week" | "month">("week");
  return <Card {...props} mode={mode} onModeChange={setMode} />;
}
const render = (ui: React.ReactElement) => rtlRender(ui);

// "Today" is Wednesday 14 Oct 2026 (local); the week starts Monday.
const NOW = new Date(2026, 9, 14, 12, 0, 0);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => {
  vi.useRealTimers();
});

const w = (iso: string, weight: number, exercise_id = "x") => ({
  id: iso,
  started_at: iso,
  ended_at: iso,
  exercises: [{ exercise_id, sets: [{ reps: 10, weight, done: true }] }],
});

describe("PeriodCard change vs last period (issue #36)", () => {
  it("shows numbers, not percentages", () => {
    const workouts = [w("2026-10-13T10:00:00", 100), w("2026-10-14T10:00:00", 100), w("2026-10-06T10:00:00", 100)];
    const { container } = render(<PeriodCard workouts={workouts as never} unit="kg" weekStart={1} />);
    expect(container.textContent).toContain("▲ 1");
    expect(container.textContent).not.toContain("%");
  });
});

describe("PeriodCard snapshot", () => {
  it("renders the body map, the comparison and no muscle list", () => {
    render(<PeriodCard workouts={[w("2026-10-13T10:00:00", 60, "bench")] as never} unit="kg" weekStart={1} />);
    expect(screen.getByRole("heading", { name: "This week" })).toBeInTheDocument();
    // Body map labels are <p>; the "Not hit yet" chips (which include the Back muscle group) are <span>.
    expect(screen.getByText("Front", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Back", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("workouts")).toBeInTheDocument();
    expect(screen.getByText("vs last week")).toBeInTheDocument();
    // The muscle list now lives in the goals card.
    expect(screen.queryByText(/Muscles hit/)).toBeNull();
    expect(screen.queryByText("Not hit yet")).toBeNull();
  });

  it("switches to the month", () => {
    render(<PeriodCard workouts={[] as never} unit="kg" weekStart={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    expect(screen.getByRole("heading", { name: "This month" })).toBeInTheDocument();
    expect(screen.getByText("vs last month")).toBeInTheDocument();
  });

  it("has no skipped workouts section, even with skipped and moved days planned", async () => {
    await planDay("2026-10-12", "r1");
    await skipDay("2026-10-12", "busy");
    await planDay("2026-10-13", "r2");
    await moveDay("2026-10-13", "2026-10-16", "tired");
    render(<PeriodCard workouts={[] as never} unit="kg" weekStart={1} />);
    expect(screen.getByRole("heading", { name: "This week" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Skipped workouts" })).toBeNull();
    expect(screen.queryByText("Skipped workouts")).toBeNull();
    expect(screen.queryByRole("list", { name: "Top skip reasons" })).toBeNull();
    expect(screen.queryByText(/skipped or moved/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    expect(screen.queryByText("Skipped workouts")).toBeNull();
  });
});
