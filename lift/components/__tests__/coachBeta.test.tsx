// @vitest-environment jsdom
// The Coach page and tab bar with accounts turned on (mocked session and server answer).
// CoachPage.test.tsx and TabBar.test.tsx cover the unlocked screens in local-only mode.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

let search = "";
let allowed = false;
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/coach",
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    auth: {
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        queueMicrotask(() => cb("INITIAL_SESSION", { user: { id: "u1" } }));
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  }),
}));

const BETA_CARDS = [/^Priorities and limits/, /^Build a split/, /^Optimise/];
const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url === "/api/coach/access" ? { allowed } : []), { status: 200 }));

async function open() {
  vi.resetModules();
  const { default: CoachPage } = await import("@/app/(tabs)/coach/page");
  const { TabBar } = await import("@/components/TabBar");
  render(
    <>
      <CoachPage />
      <TabBar />
    </>,
  );
}
const answered = () => waitFor(() => expect(localStorage.getItem("lift:coach-access")).toBe(JSON.stringify({ user: "u1", allowed })));

beforeEach(() => {
  search = "";
  localStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

describe("Coach beta access on screen", () => {
  it.each(["", "open=optimise"])("a blocked account sees only Goals and My split, and no Beta mark (?%s)", async (q) => {
    allowed = false;
    search = q;
    await open();
    await answered();
    expect(screen.getByRole("heading", { name: "Coach" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Goals/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^My split/ })).toBeInTheDocument();
    for (const name of BETA_CARDS) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Optimise" })).not.toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Coach" })).toHaveAttribute("href", "/coach");
  });

  it("a blocked account still opens Goals from the weekly goals link", async () => {
    allowed = false;
    search = "open=goals";
    await open();
    await answered();
    expect(screen.getByRole("button", { name: /^Goals/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("an allowed account gets every card in the usual order and the Beta marks, with one request for page and tab bar", async () => {
    allowed = true;
    await open();
    await waitFor(() => expect(screen.getAllByText("Beta")).toHaveLength(2));
    const cards = screen.getAllByRole("button").map((b) => b.querySelector(".font-semibold")?.textContent);
    expect(cards).toEqual(["Goals", "Priorities and limits", "Build a split", "Optimise", "My split"]);
    expect(screen.getByRole("link", { name: "Coach, beta" })).toHaveAttribute("href", "/coach");
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/coach/access")).toHaveLength(1);
  });

  it("an allowed account still lands on Optimise from /coach?open=optimise", async () => {
    allowed = true;
    search = "open=optimise";
    await open();
    expect(await screen.findByRole("button", { name: /^Optimise/, expanded: true })).toBeInTheDocument();
  });
});
