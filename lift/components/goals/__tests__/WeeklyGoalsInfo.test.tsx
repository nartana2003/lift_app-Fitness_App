// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { db } from "@/lib/offline/db";

vi.mock("@/lib/catalogue", () => ({ useCatalogue: () => ({ loading: false, exercises: [], get: () => undefined }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { WeeklyGoalsCard } from "@/components/goals/WeeklyGoalsCard";

const TEXT = /10\+ sets per muscle each week is a good target\. Yours adjusts to your goal, experience, days and muscle size\./;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

function renderCard() {
  render(<WeeklyGoalsCard workouts={[]} />);
  return screen.getByRole("button", { name: "About Weekly goals" });
}

describe("Weekly goals info popover", () => {
  it("is closed by default, next to the heading, with aria wiring on a real button", () => {
    const btn = renderCard();
    expect(screen.getByRole("heading", { name: "Weekly goals" })).toBeInTheDocument();
    expect(btn).toHaveAttribute("type", "button");
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });

  it("opens on tap, points aria-controls at the note, and closes on a second tap", () => {
    const btn = renderCard();
    fireEvent.click(btn);
    const note = screen.getByText(TEXT);
    expect(note).toHaveAttribute("role", "note");
    const source = screen.getByRole("link", { name: "American College of Sports Medicine, 2026" });
    expect(note).toContainElement(source);
    expect(source).toHaveTextContent(/^American College of Sports Medicine, 2026$/);
    expect(source).not.toHaveAttribute("aria-label");
    expect(source).toHaveClass("underline");
    expect(source.parentElement).toHaveTextContent(/^Source: American College of Sports Medicine, 2026$/);
    expect(source.parentElement).toHaveClass("text-xs", "text-muted");
    expect(source.parentElement).not.toHaveClass("underline");
    expect(source).toHaveAttribute("href", "https://doi.org/10.1249/MSS.0000000000003897");
    expect(source).toHaveAttribute("target", "_blank");
    expect(source).toHaveAttribute("rel", "noopener noreferrer");
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(btn.getAttribute("aria-controls")).toBe(note.id);
    fireEvent.click(btn);
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });

  it("closes on a tap outside but stays open on a tap inside", () => {
    const btn = renderCard();
    fireEvent.click(btn);
    fireEvent.pointerDown(screen.getByText(TEXT));
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  it("has an Edit pill that goes to the goals on Coach", () => {
    renderCard();
    const edit = screen.getByRole("link", { name: "Edit weekly goals" });
    expect(edit).toHaveTextContent(/^Edit$/);
    expect(edit).toHaveAttribute("href", "/coach?open=goals");
    expect(edit).toHaveClass("rounded-full", "bg-surface-2");
    expect(screen.queryByText("Edit goals")).not.toBeInTheDocument();
  });

  it("closes on Escape and returns focus to the icon; other keys do nothing", () => {
    const btn = renderCard();
    fireEvent.click(btn);
    fireEvent.keyDown(document, { key: "a" });
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(btn).toHaveFocus();
  });
});
