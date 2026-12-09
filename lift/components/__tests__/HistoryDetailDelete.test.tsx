// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import WorkoutDetailPage from "@/app/(tabs)/history/[id]/page";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn() }),
  usePathname: () => "/history/w1",
}));

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ json: () => Promise.resolve([]) })));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  replace.mockReset();
  await Promise.all(db.tables.map((t) => t.clear()));
  const start = new Date(Date.now() - 864e5);
  await db.workouts.put({
    id: "w1",
    started_at: start.toISOString(),
    ended_at: new Date(start.getTime() + 45 * 60e3).toISOString(),
    notes: "Push day",
    routine_id: null,
  });
});

async function open() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <WorkoutDetailPage params={Promise.resolve({ id: "w1" })} />
        <ConfirmDialogHost />
      </Suspense>,
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: "More options" }));
  return screen.findByRole("menuitem", { name: "Delete workout" });
}

describe("workout detail: Delete workout", () => {
  it("is a menu item with a trash icon in the bad colour, and the bottom button is gone", async () => {
    const btn = await open();
    expect(btn.className).toContain("text-bad");
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Delete workout" })).toBeNull();
  });

  it("deletes the workout and returns home when confirmed", async () => {
    fireEvent.click(await open());
    const dialog = await screen.findByRole("alertdialog", { name: "Delete this workout?" });
    expect(dialog).toHaveAccessibleDescription("It is removed permanently from your history.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(await db.workouts.get("w1")).toBeUndefined();
  });

  it("keeps the workout when the confirmation is declined", async () => {
    fireEvent.click(await open());
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(replace).not.toHaveBeenCalled();
    expect(await db.workouts.get("w1")).toBeDefined();
  });
});
