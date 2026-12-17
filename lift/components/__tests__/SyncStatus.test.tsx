// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";

// Background sync and photo sync are stubbed; only the banner is under test.
vi.mock("@/lib/offline/sync", async (orig) => ({ ...(await orig<typeof import("@/lib/offline/sync")>()), startSync: () => () => {} }));
vi.mock("@/lib/offline/photoSync", () => ({ syncPhotos: async () => ({ uploaded: 0, downloaded: 0, deleted: 0 }) }));
const tidy = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/catchUpWeek", () => ({ tidyCatchUp: tidy }));

const { SyncStatus, ERASE_LABEL, ERASE_CONFIRM, ERASE_TITLE } = await import("@/components/SyncStatus");
const { ConfirmDialogHost } = await import("@/components/ConfirmDialog");
const { DEAD_LETTER_KEY, PULLED_EVENT } = await import("@/lib/offline/sync");
const { OWNER_MISMATCH_EVENT } = await import("@/lib/offline/owner");
const { OWNER_MISMATCH_TEXT } = await import("@/lib/offline/syncLabel");

beforeEach(async () => {
  tidy.mockClear();
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("SyncStatus", () => {
  it("shows nothing when all is synced", () => {
    const { container } = render(<SyncStatus />);
    expect(container.textContent).toBe("");
  });

  it("shows how many items could not sync, in the neutral style", async () => {
    await db.meta.put({ key: DEAD_LETTER_KEY, value: [{ row: { id: "a" } }, { row: { id: "b" } }] });
    render(<SyncStatus />);
    const pill = await screen.findByText("2 items could not sync");
    expect(pill.className).toContain("text-muted");
    expect(pill.className).not.toContain("bg-good");
  });

  it("another account: neutral message and an explicit, confirmed erase button", async () => {
    render(
      <>
        <SyncStatus />
        <ConfirmDialogHost />
      </>,
    );
    act(() => void window.dispatchEvent(new CustomEvent(OWNER_MISMATCH_EVENT)));
    await screen.findByText(OWNER_MISMATCH_TEXT);
    const del = vi.spyOn(db, "delete");
    fireEvent.click(screen.getByRole("button", { name: ERASE_LABEL }));
    const dialog = await screen.findByRole("alertdialog", { name: ERASE_TITLE });
    expect(dialog).toHaveAccessibleDescription(ERASE_CONFIRM);
    expect(within(dialog).getByRole("button", { name: "Erase" })).toHaveClass("text-bad");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(del).not.toHaveBeenCalled();
    del.mockRestore();
  });

  it("tidies Catch up at start (not as pulled), again after each pull, and stops listening when gone", () => {
    const { unmount } = render(<SyncStatus />);
    expect(tidy).toHaveBeenCalledTimes(1);
    expect(tidy.mock.calls[0]).toEqual([]);
    act(() => void window.dispatchEvent(new CustomEvent(PULLED_EVENT)));
    expect(tidy).toHaveBeenCalledTimes(2);
    expect((tidy.mock.calls[1] as unknown[])[1]).toBe(true);
    unmount();
    window.dispatchEvent(new CustomEvent(PULLED_EVENT));
    expect(tidy).toHaveBeenCalledTimes(2);
  });
});
