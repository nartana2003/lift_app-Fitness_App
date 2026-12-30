// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

type Session = { user: { id: string } } | null;
const env = vi.hoisted(() => ({ configured: true, emit: (() => {}) as (event: string, session: unknown) => void }));
vi.mock("@/lib/supabase/configured", () => ({
  get supabaseConfigured() {
    return env.configured;
  },
}));
const onAuthStateChange = vi.fn((cb: typeof env.emit) => {
  env.emit = cb;
  return { data: { subscription: { unsubscribe() {} } } };
});
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => ({ auth: { onAuthStateChange } }) }));

const KEY = "lift:coach-access";
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "null") as unknown;
const save = (user: string, allowed: boolean) => localStorage.setItem(KEY, JSON.stringify({ user, allowed }));
const as = (id: string): Session => ({ user: { id } });
const emit = (event: string, session: Session) => act(async () => env.emit(event, session));
const answer = (allowed: unknown, status = 200) => new Response(JSON.stringify({ allowed }), { status });
const fetchMock = vi.fn<() => Promise<Response>>();

let onlineListeners: EventListener[] = [];
/** A page load: a fresh module (the answer is shared for the whole load), without the last load's window listener. */
async function mount() {
  for (const l of onlineListeners) window.removeEventListener("online", l);
  onlineListeners = [];
  vi.resetModules();
  const { useCoachAccess } = await import("@/lib/useCoachAccess");
  return { ...renderHook(() => useCoachAccess()), useCoachAccess };
}

beforeEach(() => {
  env.configured = true;
  localStorage.clear();
  onAuthStateChange.mockClear();
  fetchMock.mockReset().mockImplementation(async () => answer(true));
  vi.stubGlobal("fetch", fetchMock);
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type: string, l: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
    if (type === "online") onlineListeners.push(l as EventListener);
    add(type, l, o);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useCoachAccess", () => {
  it("local-only mode is allowed at once, with no request", async () => {
    env.configured = false;
    const { result } = await mount();
    expect(result.current).toBe(true);
    expect(onAuthStateChange).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is false until the server allows the account, then saves the answer for that user", async () => {
    const { result } = await mount();
    expect(result.current).toBe(false);
    await emit("INITIAL_SESSION", as("a"));
    await waitFor(() => expect(result.current).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith("/api/coach/access", { cache: "no-store" });
    expect(saved()).toEqual({ user: "a", allowed: true });
  });

  it("asks once for all components, renders and repeated auth events", async () => {
    const { rerender, useCoachAccess } = await mount();
    const second = renderHook(() => useCoachAccess());
    await emit("INITIAL_SESSION", as("a"));
    await emit("SIGNED_IN", as("a"));
    await emit("TOKEN_REFRESHED", as("a"));
    rerender();
    second.unmount();
    renderHook(() => useCoachAccess());
    act(() => void window.dispatchEvent(new Event("online")));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onAuthStateChange).toHaveBeenCalledTimes(1);
  });

  it("uses the saved answer while the request runs, and a definite no replaces it", async () => {
    save("a", true);
    let reply!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise((r) => (reply = r)));
    const { result } = await mount();
    await emit("INITIAL_SESSION", as("a"));
    expect(result.current).toBe(true);
    await act(async () => reply(answer(false)));
    await waitFor(() => expect(result.current).toBe(false));
    expect(saved()).toEqual({ user: "a", allowed: false });
  });

  it.each([
    ["offline", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a server error", async () => new Response("oops", { status: 500 })],
    ["401", async () => answer(undefined, 401)],
    ["a page instead of JSON", async () => new Response("<html>", { status: 200 })],
    ["an unknown body", async () => answer("yes")],
  ])("%s keeps the last answer, or stays blocked with none", async (_name, reply) => {
    fetchMock.mockImplementation(reply);
    save("a", true);
    const first = await mount();
    await emit("INITIAL_SESSION", as("a"));
    expect(first.result.current).toBe(true);
    expect(saved()).toEqual({ user: "a", allowed: true });
    first.unmount();

    localStorage.clear();
    const second = await mount();
    await emit("INITIAL_SESSION", as("a"));
    expect(second.result.current).toBe(false);
    expect(saved()).toBeNull();
  });

  it("asks again after a failure once the phone is back online", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = await mount();
    await emit("INITIAL_SESSION", as("a"));
    expect(result.current).toBe(false);
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("another account on the same device does not inherit the answer, even offline", async () => {
    save("a", true);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = await mount();
    await emit("INITIAL_SESSION", as("b"));
    expect(result.current).toBe(false);
    expect(saved()).toBeNull();
  });

  it("switching accounts without a reload blocks at once and ignores the first account's late answer", async () => {
    const { result } = await mount();
    let late!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValueOnce(answer(false));
    await emit("INITIAL_SESSION", as("a"));
    await emit("SIGNED_IN", as("b"));
    await act(async () => late(answer(true)));
    expect(result.current).toBe(false);
    await waitFor(() => expect(saved()).toEqual({ user: "b", allowed: false }));
  });

  it("signing out forgets the answer", async () => {
    const { result } = await mount();
    await emit("INITIAL_SESSION", as("a"));
    await waitFor(() => expect(result.current).toBe(true));
    await emit("SIGNED_OUT", null);
    expect(result.current).toBe(false);
    expect(saved()).toBeNull();
  });

  it("offline with an expired session keeps the tester's saved answer", async () => {
    save("a", true);
    const { result } = await mount();
    await emit("INITIAL_SESSION", null);
    expect(result.current).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the saved answer after a short wait when Supabase is still retrying the session", async () => {
    save("a", true);
    vi.useFakeTimers();
    const { result } = await mount();
    expect(result.current).toBe(false);
    act(() => void vi.advanceTimersByTime(3000));
    expect(result.current).toBe(true);
  });

  it("no session and a missing, blocked or broken saved answer stays blocked", async () => {
    for (const v of [null, '{"user":"a","allowed":false}', '{"user":"a","allowed":"true"}', '{"allowed":true}', "not json"]) {
      localStorage.clear();
      if (v) localStorage.setItem(KEY, v);
      const { result, unmount } = await mount();
      await emit("INITIAL_SESSION", null);
      expect(result.current).toBe(false);
      unmount();
    }
  });

  it("the erase action clears the saved answer", async () => {
    save("a", true);
    const { clearAppLocalStorage } = await import("@/lib/offline/owner");
    clearAppLocalStorage();
    expect(saved()).toBeNull();
  });
});
