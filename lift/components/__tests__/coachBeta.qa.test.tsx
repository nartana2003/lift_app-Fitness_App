// @vitest-environment jsdom
// QA: account switches, late answers, tampered or blocked storage, and what an outsider can still do.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const env = vi.hoisted(() => ({ emit: (() => {}) as (event: string, session: unknown) => void }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/coach",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: {
      onAuthStateChange: (cb: typeof env.emit) => {
        env.emit = cb;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  }),
}));

const KEY = "lift:coach-access";
const BETA_CARDS = [/^Priorities and limits/, /^Build a split/, /^Optimise/];
const answer = (allowed: boolean) => new Response(JSON.stringify({ allowed }));
const fetchMock = vi.fn<(url: string) => Promise<Response>>();
const emit = (event: string, id: string | null) => act(async () => env.emit(event, id ? { user: { id } } : null));
const locked = () => {
  for (const name of BETA_CARDS) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.queryByText("Beta")).not.toBeInTheDocument();
};
const unlocked = () => {
  for (const name of BETA_CARDS) expect(screen.getByRole("button", { name })).toBeInTheDocument();
};
const deferred = () => {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
};

async function open() {
  vi.resetModules();
  const { default: CoachPage } = await import("@/app/(tabs)/coach/page");
  const { TabBar } = await import("@/components/TabBar");
  return render(
    <>
      <CoachPage />
      <TabBar />
    </>,
  );
}

beforeEach(async () => {
  const { db } = await import("@/lib/offline/db");
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  fetchMock.mockReset().mockImplementation(async () => answer(false));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Coach beta on screen, hostile cases", () => {
  it("another account signing in drops the tester's cards at once, before the server answers", async () => {
    fetchMock.mockResolvedValueOnce(answer(true));
    await open();
    await emit("INITIAL_SESSION", "tester");
    await waitFor(unlocked);
    fetchMock.mockReturnValueOnce(deferred().promise);
    await emit("SIGNED_IN", "other");
    locked();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("a yes that arrives after sign-out is ignored and not saved", async () => {
    const late = deferred();
    fetchMock.mockReturnValueOnce(late.promise);
    await open();
    await emit("INITIAL_SESSION", "tester");
    await emit("SIGNED_OUT", null);
    await act(async () => late.resolve(answer(true)));
    locked();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("the tester signing out and back in is asked again and unlocked", async () => {
    fetchMock.mockImplementation(async () => answer(true));
    await open();
    await emit("INITIAL_SESSION", "tester");
    await waitFor(unlocked);
    await emit("SIGNED_OUT", null);
    locked();
    await emit("SIGNED_IN", "tester");
    await waitFor(unlocked);
    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/coach/access")).toHaveLength(2);
  });

  it("a hand-written yes in storage is corrected by the server", async () => {
    localStorage.setItem(KEY, JSON.stringify({ user: "other", allowed: true }));
    await open();
    await emit("INITIAL_SESSION", "other");
    await waitFor(locked);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ user: "other", allowed: false });
  });

  it.each(["true", "null", "[]", "1", '{"user":1,"allowed":true}', '{"user":"other","allowed":1}', "{"])("junk in storage (%s) does not unlock offline or crash", async (junk) => {
    localStorage.setItem(KEY, junk);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await emit("INITIAL_SESSION", "other");
    locked();
    expect(screen.getByRole("button", { name: /^My split/ })).toBeInTheDocument();
  });

  it("storage that throws still unlocks a tester from the server", async () => {
    for (const m of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, m).mockImplementation(() => {
        throw new Error("blocked");
      });
    }
    fetchMock.mockImplementation(async () => answer(true));
    await open();
    await emit("INITIAL_SESSION", "tester");
    await waitFor(unlocked);
  });

  it("an outsider can make and edit a split and use Goals, and nothing points at a hidden card", async () => {
    const { container } = await open();
    await emit("INITIAL_SESSION", "other");
    fireEvent.click(screen.getByRole("button", { name: /^Goals/ }));
    fireEvent.click(screen.getByRole("button", { name: /Weekly set targets/ }));
    expect(screen.getByRole("button", { name: "More Chest sets" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^My split/ }));
    expect(container.textContent).not.toMatch(/Build a split|Optimise|Priorities and limits/);
    fireEvent.click(await screen.findByRole("button", { name: "Build my own" }));
    fireEvent.click(await screen.findByRole("button", { name: "+ Add day" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2));
    expect(container.textContent).not.toMatch(/Build a split|Optimise|Priorities and limits/);
    locked();
    expect(fetchMock.mock.calls.map(([u]) => u).filter((u) => u.startsWith("/api/ai/"))).toEqual([]);
  });
});
