// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { resetFeedbackList } from "@/lib/feedback/listCache";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";

const signOut = vi.fn(async () => ({}));
const replace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/profile",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: {
      signOut,
      getSession: async () => ({ data: { session: { user: { email: "sam@example.com" } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}));

import ProfilePage from "@/app/(tabs)/profile/page";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetFeedbackList();
  signOut.mockClear();
  replace.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
});

afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  render(
    <>
      <ProfilePage />
      <ConfirmDialogHost />
    </>,
  );
}

describe("Profile sign out", () => {
  it("signs out at once when nothing is waiting to sync", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(replace).toHaveBeenCalledWith("/login");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks first when changes are not synced, and stays signed in on Cancel", async () => {
    await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "m1" }, created_at: 1 } as never);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Some changes are not synced yet");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(signOut).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("asks too when only a dead-lettered item remains and the outbox is empty", async () => {
    await db.meta.put({ key: "outbox:dead", value: [{ table: "measurements", op: "upsert", row: { id: "m1" } }] });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("another account cannot sign in here");
    expect(signOut).not.toHaveBeenCalled();
  });

  it("signs out when the warning is confirmed", async () => {
    await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "m1" }, created_at: 1 } as never);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await screen.findByRole("alertdialog");
    const buttons = screen.getAllByRole("button", { name: "Sign out" });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(replace).toHaveBeenCalledWith("/login");
  });
});
