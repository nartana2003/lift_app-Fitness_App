// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const reportCrash = vi.hoisted(() => vi.fn());
vi.mock("@/lib/monitoring/report", () => ({ reportCrash }));

vi.mock("@/app/globals.css", () => ({}));

import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import NotFound from "@/app/not-found";
import { THEME_STORAGE_KEY } from "@/lib/theme";

beforeEach(() => reportCrash.mockClear());

describe("error page", () => {
  it("reports the error once, retries, and never shows its message", () => {
    const retry = vi.fn();
    const error = new Error("chicken 200g");
    const { rerender } = render(<ErrorPage error={error} retry={retry} />);
    rerender(<ErrorPage error={error} retry={retry} />);
    expect(reportCrash.mock.calls).toEqual([[error]]);
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to Home" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("chicken");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("global error page", () => {
  it("shows the same screen in the saved theme and reports the error", () => {
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {}); // <html> inside the test's <div>
    render(<GlobalError error="boom" retry={() => {}} />);
    quiet.mockRestore();
    expect(reportCrash).toHaveBeenCalledWith("boom");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});

describe("not-found page", () => {
  it("links to Home and reports nothing", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
    expect(reportCrash).not.toHaveBeenCalled();
  });
});
