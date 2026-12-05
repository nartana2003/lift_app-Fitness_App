// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ExerciseDemo } from "@/components/ExerciseDemo";

const URLS = ["https://img.test/a.jpg", "https://img.test/b.jpg"];

function reducedMotion(on: boolean) {
  window.matchMedia = vi.fn((q: string) => ({ matches: on && q === "(prefers-reduced-motion: reduce)", addEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.useFakeTimers();
  reducedMotion(false);
});
afterEach(() => vi.useRealTimers());

describe("ExerciseDemo", () => {
  it("exposes only the visible frame to screen readers and flips frames", () => {
    render(<ExerciseDemo urls={URLS} alt="Squat" />);
    const shown = () => screen.getAllByRole("img", { name: "Squat" });
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toHaveAttribute("src", URLS[0]);
    const all = document.querySelectorAll("img");
    expect(all).toHaveLength(2);
    expect(all[1]).toHaveAttribute("alt", "");
    expect(all[1]).toHaveAttribute("aria-hidden", "true");
    act(() => vi.advanceTimersByTime(1000));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toHaveAttribute("src", URLS[1]);
    expect(all[0]).toHaveAttribute("aria-hidden", "true");
  });

  it("keeps the first frame still when the user prefers reduced motion", () => {
    reducedMotion(true);
    render(<ExerciseDemo urls={URLS} alt="Squat" />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("img", { name: "Squat" })).toHaveAttribute("src", URLS[0]);
  });

  it("does not flip a single photo", () => {
    render(<ExerciseDemo urls={URLS.slice(0, 1)} alt="Squat" small />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("img", { name: "Squat" })).toHaveAttribute("src", URLS[0]);
  });

  it("labels the empty placeholder", () => {
    const { rerender } = render(<ExerciseDemo urls={[]} alt="Squat" />);
    expect(screen.getByRole("img", { name: "No photo of Squat" })).toBeInTheDocument();
    rerender(<ExerciseDemo urls={[]} alt="" small />);
    expect(screen.getByRole("img", { name: "No photo" })).toBeInTheDocument();
  });
});
