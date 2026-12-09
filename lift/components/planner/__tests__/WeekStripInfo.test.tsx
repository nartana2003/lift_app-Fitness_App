// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import { WeekStrip } from "@/components/planner/WeekStrip";

const TEXT = "Plan your training by date. Tap a day to pick a routine and set a reminder, or drag a planned day to move it.";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function renderStrip() {
  render(<WeekStrip />);
  await waitFor(() => expect(screen.getByRole("list")).toBeInTheDocument());
  return screen.getByRole("button", { name: "About Weekly Plan" });
}

describe("Weekly Plan info popover", () => {
  it("is closed by default with aria wiring on a real button", async () => {
    const btn = await renderStrip();
    expect(btn.tagName).toBe("BUTTON");
    expect(btn).toHaveAttribute("type", "button");
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });

  it("opens on tap, points aria-controls at the note, and closes on a second tap", async () => {
    const btn = await renderStrip();
    fireEvent.click(btn);
    const note = screen.getByText(TEXT);
    expect(note).toHaveAttribute("role", "note");
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(btn.getAttribute("aria-controls")).toBe(note.id);
    fireEvent.click(btn);
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on a tap outside but stays open on a tap inside", async () => {
    const btn = await renderStrip();
    fireEvent.click(btn);
    fireEvent.pointerDown(screen.getByText(TEXT));
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape and returns focus to the icon; other keys do nothing", async () => {
    const btn = await renderStrip();
    fireEvent.click(btn);
    fireEvent.keyDown(document, { key: "a" });
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    expect(btn).toHaveFocus();
  });
});
