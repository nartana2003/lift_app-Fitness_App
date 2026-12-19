// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useToday } from "../useToday";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 9, 14, 23, 59, 0) });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useToday", () => {
  it("starts as today's local day key", () => {
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-10-14");
  });

  it("moves to the next day at local midnight", () => {
    const { result } = renderHook(() => useToday());
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current).toBe("2026-10-14");
    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    expect(result.current).toBe("2026-10-15");
  });

  it("keeps rolling over on later days", () => {
    const { result } = renderHook(() => useToday());
    act(() => {
      vi.advanceTimersByTime(24 * 3600 * 1000 + 61_000);
    });
    expect(result.current).toBe("2026-10-16");
  });

  it("catches up when the page becomes visible again after sleeping", () => {
    const { result } = renderHook(() => useToday());
    // The device slept: the clock jumped without the timer firing.
    vi.setSystemTime(new Date(2026, 9, 19, 8, 0, 0));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe("2026-10-19");
  });

  it("stops listening and ticking after unmount", () => {
    const { result, unmount } = renderHook(() => useToday());
    unmount();
    vi.setSystemTime(new Date(2026, 9, 20, 8, 0, 0));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(48 * 3600 * 1000);
    expect(result.current).toBe("2026-10-14");
  });
});
