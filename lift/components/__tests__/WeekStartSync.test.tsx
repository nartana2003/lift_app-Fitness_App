// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { saveSettings } from "@/lib/settings";

// The save itself is covered in lib/push/__tests__/client.test.ts.
const sync = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/push/client", () => ({ syncWeekStart: sync }));

const { WeekStartSync } = await import("@/components/WeekStartSync");

beforeEach(async () => {
  await db.meta.clear();
  sync.mockClear();
});

it("syncs when the app opens, when the week start changes and when back online, not for other settings", async () => {
  const { unmount } = render(<WeekStartSync />);
  await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
  await act(() => saveSettings({ weekStart: 0 }));
  await waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  await act(async () => {
    await saveSettings({ unit: "lb" });
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(sync).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event("online"));
  expect(sync).toHaveBeenCalledTimes(3);
  unmount();
  window.dispatchEvent(new Event("online"));
  expect(sync).toHaveBeenCalledTimes(3);
});
