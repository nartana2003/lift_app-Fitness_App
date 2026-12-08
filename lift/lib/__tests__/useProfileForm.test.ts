// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

// The profile state shared by Profile and Edit profile: loads once, autosaves a
// moment after an edit, saves at once when the screen is left, and the next
// screen's load waits for that save. In-memory fake Supabase; no network.

const sb = vi.hoisted(() => {
  const state = {
    configured: false,
    session: null as { user: { id: string; email?: string } } | null,
    listeners: new Set<(event: string, session: { user: { id: string; email?: string } } | null) => void>(),
  };
  const client = {
    auth: {
      getSession: async () => ({ data: { session: state.session } }),
      getUser: async () => ({ data: { user: state.session?.user ?? null } }),
      onAuthStateChange: (cb: (event: string, session: { user: { id: string; email?: string } } | null) => void) => {
        state.listeners.add(cb);
        return { data: { subscription: { unsubscribe: () => state.listeners.delete(cb) } } };
      },
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async () => ({ error: null }),
    }),
  };
  return { state, client };
});

vi.mock("@/lib/supabase/configured", () => ({
  get supabaseConfigured() {
    return sb.state.configured;
  },
}));
vi.mock("../supabase/configured", () => ({
  get supabaseConfigured() {
    return sb.state.configured;
  },
}));
vi.mock("../supabase/client", () => ({ supabaseBrowser: () => sb.client }));

// saveProfile is the real one unless a test swaps in a save that never settles.
const saves = vi.hoisted(() => ({ stall: false }));
vi.mock("../profile", async (importOriginal) => {
  const real = await importOriginal<typeof import("../profile")>();
  return { ...real, saveProfile: (...a: Parameters<typeof real.saveProfile>) => (saves.stall ? new Promise<boolean>(() => {}) : real.saveProfile(...a)) };
});

const { db } = await import("../offline/db");
const { SAVE_WAIT_MS, useProfileForm } = await import("../useProfileForm");

const stored = async () => (await db.meta.get("profile"))?.value as Record<string, unknown> | undefined;
const SAVED = { name: "Sam Lifter", email: "sam@example.com", phone: "", gender: "", birth_date: "" };

beforeEach(async () => {
  saves.stall = false;
  await db.meta.clear();
  Object.assign(sb.state, { configured: false, session: null });
  sb.state.listeners.clear();
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
});

describe("useProfileForm", () => {
  it("loads the saved profile and is ready", async () => {
    await db.meta.put({ key: "profile", value: SAVED });
    const { result } = renderHook(() => useProfileForm(() => {}));
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.profile).toEqual(SAVED);
    expect(result.current.loadFailed).toBe(false);
    expect(result.current.signedIn).toBe(false);
  });

  it("autosaves an edit a moment later and says Saved", async () => {
    const flash = vi.fn();
    const { result } = renderHook(() => useProfileForm(flash));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.set("phone", "+1 555 0100"));
    expect(await stored()).toBeUndefined();
    await waitFor(() => expect(flash).toHaveBeenCalledWith("Saved"));
    expect(await stored()).toMatchObject({ phone: "+1 555 0100" });
  });

  it("an untouched profile is never saved", async () => {
    const flash = vi.fn();
    const { result, unmount } = renderHook(() => useProfileForm(flash));
    await waitFor(() => expect(result.current.ready).toBe(true));
    unmount();
    await new Promise((r) => setTimeout(r, 800));
    expect(flash).not.toHaveBeenCalled();
    expect(await stored()).toBeUndefined();
  });

  it("leaving straight after typing saves, and the next screen loads the new value", async () => {
    await db.meta.put({ key: "profile", value: SAVED });
    const edit = renderHook(() => useProfileForm(() => {}));
    await waitFor(() => expect(edit.result.current.ready).toBe(true));
    act(() => edit.result.current.set("name", "Nat Tester"));
    // Back before the 700 ms autosave.
    edit.unmount();
    const profile = renderHook(() => useProfileForm(() => {}));
    await waitFor(() => expect(profile.result.current.ready).toBe(true));
    expect(profile.result.current.profile.name).toBe("Nat Tester");
    expect(await stored()).toMatchObject({ name: "Nat Tester" });
  });

  it("a save that never settles holds the next load only until the cap", async () => {
    await db.meta.put({ key: "profile", value: SAVED });
    const edit = renderHook(() => useProfileForm(() => {}));
    await waitFor(() => expect(edit.result.current.ready).toBe(true));
    saves.stall = true;
    act(() => edit.result.current.set("name", "Never Lands"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      edit.unmount();
      const next = renderHook(() => useProfileForm(() => {}));
      await act(() => vi.advanceTimersByTimeAsync(SAVE_WAIT_MS - 100));
      expect(next.result.current.ready).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(100));
      vi.useRealTimers();
      await waitFor(() => expect(next.result.current.ready).toBe(true));
      // The stalled save never wrote, so the device copy is what loads.
      expect(next.result.current.profile.name).toBe("Sam Lifter");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save on leaving that fails is not an unhandled rejection", async () => {
    const edit = renderHook(() => useProfileForm(() => {}));
    await waitFor(() => expect(edit.result.current.ready).toBe(true));
    act(() => edit.result.current.set("name", "Fails"));
    const put = vi.spyOn(db.meta, "put").mockRejectedValue(new Error("disk full"));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      edit.unmount();
      // No later load attaches a handler: the save on its own must not reject unhandled.
      await new Promise((r) => setTimeout(r, 50));
      expect(put).toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      put.mockRestore();
    }
  });

  it("signed in: fills the email from the session and says so", async () => {
    sb.state.configured = true;
    sb.state.session = { user: { id: "u1", email: "me@example.com" } };
    await db.meta.put({ key: "profile", value: { ...SAVED, email: "" } });
    const { result } = renderHook(() => useProfileForm(() => {}));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.signedIn).toBe(true);
    expect(result.current.profile.email).toBe("me@example.com");
  });

  it("an offline fresh device is not trusted: nothing is saved, then it loads when back online", async () => {
    sb.state.configured = true;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    const flash = vi.fn();
    const { result } = renderHook(() => useProfileForm(flash));
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.ready).toBe(true);
    act(() => result.current.set("name", "Typed offline"));
    await new Promise((r) => setTimeout(r, 800));
    expect(flash).not.toHaveBeenCalled();
    expect(await stored()).toBeUndefined();

    // Back online with a session: the cloud has no row, so the load is trusted and the typed name is kept and saved.
    sb.state.session = { user: { id: "u1", email: "me@example.com" } };
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.loadFailed).toBe(false));
    expect(result.current.profile.name).toBe("Typed offline");
    await waitFor(() => expect(flash).toHaveBeenCalled());
    expect(await stored()).toMatchObject({ name: "Typed offline" });
  });
});
