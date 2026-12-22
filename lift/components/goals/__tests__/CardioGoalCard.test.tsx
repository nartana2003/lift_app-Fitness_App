// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { setCardioMinutes } from "@/lib/goals";
import type { WorkoutLite } from "@/lib/progress";
import { CardioGoalCard } from "@/components/goals/CardioGoalCard";

// "Today" is Wednesday 14 Oct 2026 (local); the week starts Monday 12 Oct.
const NOW = new Date(2026, 9, 14, 12, 0, 0);

const workout = (start: Date, exercises: [string, { duration_sec?: number; distance_km?: number }[]][]): WorkoutLite => ({
  id: start.toISOString(),
  started_at: start.toISOString(),
  ended_at: start.toISOString(),
  notes: null,
  volume: 0,
  setCount: 0,
  exercises: exercises.map(([exercise_id, sets]) => ({ exercise_id, sets: sets.map((s) => ({ reps: 0, weight: 0, ...s })) })),
});

// 30 min run (counts 60) + 30 min bike = 90 min; 6 + 8.2 = 14.2 km. Last week's ride does not count.
const WEEK: WorkoutLite[] = [
  workout(new Date(2026, 9, 12, 8), [["Running_Treadmill", [{ duration_sec: 1800, distance_km: 6 }]]]),
  workout(new Date(2026, 9, 14, 7), [["Bicycling", [{ duration_sec: 1800, distance_km: 8.2 }]]]),
  workout(new Date(2026, 9, 11, 8), [["Bicycling", [{ duration_sec: 3600, distance_km: 20 }]]]),
];

const TEXT = /^Aim for 150\+ minutes of moderate cardio a week\. Running and rope jumping count double\./;
const byText = (t: string) => screen.getByText((_, el) => el?.tagName === "SPAN" && el.textContent === t);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await Promise.all(db.tables.map((t) => t.clear()));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CardioGoalCard", () => {
  it("shows this week's minutes against the default 150 and the km total", async () => {
    render(<CardioGoalCard workouts={WEEK} />);
    expect(screen.getByRole("heading", { name: "Cardio goal" })).toHaveClass("text-base", "font-bold");
    expect(byText("90 / 150 min")).toBeInTheDocument();
    expect(byText("14.2 km")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: "Cardio minutes this week" });
    expect(bar).toHaveAttribute("aria-valuenow", "90");
    expect(bar).toHaveAttribute("aria-valuemax", "150");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("60%");
    // No "to go" or "days left" line on this card.
    expect(screen.queryByText(/to go|days? left/)).not.toBeInTheDocument();
  });

  it("shows zero with no cardio this week", () => {
    render(<CardioGoalCard workouts={[]} />);
    expect(byText("0 / 150 min")).toBeInTheDocument();
    expect(byText("0 km")).toBeInTheDocument();
  });

  it("uses the stored goal and caps the bar at full", async () => {
    await setCardioMinutes(60);
    render(<CardioGoalCard workouts={WEEK} />);
    expect(await screen.findByText((_, el) => el?.tagName === "SPAN" && el.textContent === "90 / 60 min")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "60");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("100%");
  });

  it("info icon opens the WHO note with the source name as an underlined link", () => {
    render(<CardioGoalCard workouts={[]} />);
    const btn = screen.getByRole("button", { name: "About Cardio goal" });
    expect(btn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(btn);
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(TEXT);
    const link = screen.getByRole("link", { name: "World Health Organization guidelines, 2020" });
    expect(note).toContainElement(link);
    expect(link).toHaveTextContent(/^World Health Organization guidelines, 2020$/);
    expect(link).not.toHaveAttribute("aria-label");
    expect(link).toHaveClass("underline");
    expect(link).toHaveAttribute("href", "https://doi.org/10.1136/bjsports-2020-102955");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.parentElement).toHaveTextContent(/^Source: World Health Organization guidelines, 2020$/);
    expect(link.parentElement).not.toHaveClass("underline");
    expect(btn.getAttribute("aria-controls")).toBe(note.id);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(btn).toHaveFocus();
  });

  it("Edit opens a minutes field; Save stores the new goal", async () => {
    render(<CardioGoalCard workouts={WEEK} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cardio goal" }));
    const input = screen.getByRole("spinbutton", { name: "Weekly cardio minutes" });
    expect(input).toHaveValue(150);
    expect(screen.queryByRole("button", { name: "Edit cardio goal" })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "200" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(byText("90 / 200 min")).toBeInTheDocument());
    expect(((await db.meta.get("goals"))?.value as { cardioMinutes: number }).cardioMinutes).toBe(200);
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  });

  it("Enter in the field saves too", async () => {
    render(<CardioGoalCard workouts={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cardio goal" }));
    const input = screen.getByRole("spinbutton", { name: "Weekly cardio minutes" });
    fireEvent.change(input, { target: { value: "75" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(byText("0 / 75 min")).toBeInTheDocument());
  });

  it("Save is disabled for an invalid value, and a forced submit stores nothing", async () => {
    render(<CardioGoalCard workouts={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cardio goal" }));
    const input = screen.getByRole("spinbutton", { name: "Weekly cardio minutes" });
    for (const v of ["", "0", "2.5", "99999"]) {
      fireEvent.change(input, { target: { value: v } });
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    }
    fireEvent.submit(input.closest("form")!);
    await new Promise((r) => setTimeout(r, 20));
    expect(await db.meta.get("goals")).toBeUndefined();
    expect(screen.getByRole("spinbutton")).toBeInTheDocument();
  });

  it("Cancel closes the field without saving", async () => {
    render(<CardioGoalCard workouts={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cardio goal" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(byText("0 / 150 min")).toBeInTheDocument();
    expect(await db.meta.get("goals")).toBeUndefined();
  });

  it("the progress row opens the cardio history sheet, and Close closes it", () => {
    render(<CardioGoalCard workouts={WEEK} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cardio history/ }));
    const dialog = screen.getByRole("dialog", { name: "Cardio history" });
    expect(dialog).toHaveTextContent("Minutes per week · goal 150");
    expect(screen.getByTestId("cardio-readout")).toHaveTextContent("12-18 Oct: 90 min");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("the Edit pill is separate from the history button", () => {
    render(<CardioGoalCard workouts={WEEK} />);
    const history = screen.getByRole("button", { name: /^Cardio history/ });
    expect(history).not.toContainElement(screen.getByRole("button", { name: "Edit cardio goal" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit cardio goal" }));
    expect(screen.queryByRole("button", { name: /^Cardio history/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
