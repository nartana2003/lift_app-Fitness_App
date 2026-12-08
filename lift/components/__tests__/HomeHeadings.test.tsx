// @vitest-environment jsdom
// Home: "Weekly Snapshot" and "Weekly Plan" are section headings with the same style.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { db } from "@/lib/offline/db";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/HistoryList", () => ({ HistoryList: () => <div>History stub</div> }));

import Home from "@/app/(tabs)/page";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("Home section headings", () => {
  it("Weekly Snapshot and Weekly Plan share the same heading classes, both outside their cards", async () => {
    render(<Home />);
    const snapshot = await screen.findByRole("heading", { level: 2, name: "Weekly Snapshot" });
    const plan = await screen.findByRole("heading", { level: 2, name: "Weekly Plan" });
    expect(snapshot.className).toBe(plan.className);
    expect(snapshot.className).toBe("text-lg font-bold mb-2");
    expect(snapshot.closest(".card")).toBeNull();
    expect(plan.closest(".card")).toBeNull();
    // Snapshot first, then the plan.
    expect(snapshot.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
