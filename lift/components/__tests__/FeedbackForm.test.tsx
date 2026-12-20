// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { FeedbackForm, FeedbackThread, FEEDBACK_MAX, useNewFeedbackReply } from "@/components/FeedbackForm";
import { Collapsible } from "@/components/Collapsible";
import { MAX_FEEDBACK_CHARS } from "@/lib/feedback/submit";
import { FEEDBACK_CACHE_KEY, resetFeedbackList } from "@/lib/feedback/listCache";

type Reply = { status: number; body?: unknown } | Error;

let getReply: Reply;
let postReplies: Reply[];
const posted: unknown[] = [];

function respond(r: Reply) {
  if (r instanceof Error) return Promise.reject(r);
  return Promise.resolve(Response.json(r.body ?? {}, { status: r.status }));
}

beforeEach(() => {
  // The list request is shared for a short while (lib/feedback/listCache.ts); each test starts fresh.
  resetFeedbackList();
  localStorage.removeItem(FEEDBACK_CACHE_KEY);
  getReply = { status: 200, body: { items: [] } };
  postReplies = [];
  posted.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push(JSON.parse(init.body as string));
        return respond(postReplies.shift() ?? { status: 200, body: { ok: true, number: 1 } });
      }
      return respond(getReply);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

// Same formatters as the component, so the test passes in any locale.
const fullDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

const box = () => screen.getByLabelText("Feedback message") as HTMLTextAreaElement;
const sendBtn = () => screen.getByRole("button", { name: "Send" });

describe("FeedbackForm", () => {
  it("keeps the client cap in step with the server", () => {
    expect(FEEDBACK_MAX).toBe(MAX_FEEDBACK_CHARS);
  });

  it("counts characters and disables Send while blank", () => {
    render(<FeedbackForm />);
    expect(screen.getByText(`0 / ${FEEDBACK_MAX}`)).toBeInTheDocument();
    expect(sendBtn()).toBeDisabled();
    fireEvent.change(box(), { target: { value: "   " } });
    expect(sendBtn()).toBeDisabled();
    fireEvent.change(box(), { target: { value: "Great app" } });
    expect(screen.getByText(`9 / ${FEEDBACK_MAX}`)).toBeInTheDocument();
    expect(sendBtn()).toBeEnabled();
    expect(box().maxLength).toBe(FEEDBACK_MAX);
  });

  it("sends the trimmed message, clears the box and thanks the user", async () => {
    render(<FeedbackForm />);
    fireEvent.change(box(), { target: { value: "  Add a plate calculator  " } });
    fireEvent.click(sendBtn());
    expect(await screen.findByText("Thanks, your feedback was sent.")).toBeInTheDocument();
    expect(posted).toEqual([{ message: "Add a plate calculator" }]);
    expect(box().value).toBe("");
  });

  it.each([
    [{ status: 503 }, "Feedback is not set up yet."],
    [{ status: 429 }, "Too many messages, try again in a minute."],
    [{ status: 401 }, "Sign in to send feedback."],
    [{ status: 500 }, "Could not send. Check your connection and try again."],
    [new Error("offline"), "Could not send. Check your connection and try again."],
  ] as [Reply, string][])("shows an error and keeps the text (%#)", async (reply, text) => {
    postReplies = [reply];
    render(<FeedbackForm />);
    fireEvent.change(box(), { target: { value: "Keep me" } });
    fireEvent.click(sendBtn());
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(box().value).toBe("Keep me");
    expect(sendBtn()).toBeEnabled();
  });

  it("lists past feedback as rows with a status pill, a date and a link to each thread", async () => {
    getReply = {
      status: 200,
      body: {
        items: [
          { number: 2, message: "Timer sound\nmore detail", created_at: "2026-11-02T10:00:00Z", status: "fixed" },
          { number: 1, message: "Dark mode", created_at: "2026-11-01T10:00:00Z", status: "open" },
          { number: 3, message: "Old idea", created_at: "2026-10-01T10:00:00Z", status: "unknown" },
          { number: 4, message: "Gone", created_at: "2026-10-01T10:00:00Z", status: "closed" },
        ],
      },
    };
    render(<FeedbackForm />);
    const list = await screen.findByRole("list", { name: "Your feedback" });
    expect(screen.getByText("Your messages").className).toContain("uppercase");
    expect(list.textContent).toContain("Timer sound");
    expect(list.textContent).not.toContain("more detail");
    const links = within(list).getAllByRole("link");
    // Open first, then newest first (the higher number on a tie).
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/profile/feedback/1", "/profile/feedback/2", "/profile/feedback/4", "/profile/feedback/3"]);
    for (const a of links) expect(a.className).toContain("min-h-[52px]");
    // Four messages: the filter chips show, but no Show more row.
    expect(screen.getByRole("group", { name: "Filter messages" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
    expect(within(links[1]).getByText(fullDate("2026-11-02T10:00:00Z"))).toBeInTheDocument();
    expect(within(list).getByText("Fixed").className).toContain("bg-accent");
    for (const t of ["Open", "Closed", "Status unavailable"]) {
      expect(within(list).getByText(t).className).not.toContain("bg-accent");
      expect(within(list).getByText(t).className).toContain("text-muted");
    }
    // Nothing from the developer: no new-reply dot.
    expect(list.textContent).not.toContain("new reply");
  });

  it("hides the list quietly when it cannot load, and the form still works", async () => {
    getReply = { status: 401 };
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("list", { name: "Your feedback" })).toBeNull();
    fireEvent.change(box(), { target: { value: "hi" } });
    fireEvent.click(sendBtn());
    expect(await screen.findByText("Thanks, your feedback was sent.")).toBeInTheDocument();
  });

  it("reloads the list after a successful send", async () => {
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    getReply = { status: 200, body: { items: [{ number: 9, message: "New one", created_at: "2026-11-08T10:00:00Z", status: "open" }] } };
    fireEvent.change(box(), { target: { value: "New one" } });
    fireEvent.click(sendBtn());
    expect(await screen.findByRole("link", { name: /New one/ })).toBeInTheDocument();
  });

  it("prefills a follow-up to the old report from ?followup=", () => {
    window.history.replaceState(null, "", "/profile?feedback=open&followup=7");
    try {
      render(<FeedbackForm />);
      expect(box().value).toBe("Follow-up to #7: ");
      expect(sendBtn()).toBeEnabled();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("prefills nothing without ?followup=", () => {
    render(<FeedbackForm />);
    expect(box().value).toBe("");
  });

  it("shows nothing below the form when there are no messages yet", async () => {
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByText("Your messages")).toBeNull();
  });

  it("uses a compact 16px box and a rounded Send button with a 44px tap area", () => {
    render(<FeedbackForm />);
    expect(box().rows).toBe(3);
    expect(box().className).toContain("text-base");
    expect(sendBtn().className).toContain("rounded-full");
    expect(sendBtn().className).toContain("before:-inset-y-2");
    expect(sendBtn().className).toContain("disabled:bg-border");
  });
});

describe("FeedbackForm new-reply dot", () => {
  const withReply = {
    status: 200,
    body: {
      items: [
        {
          number: 7,
          message: "Dark mode",
          created_at: "2026-11-01T10:00:00Z",
          status: "fixed",
          replies: [{ from: "developer", body: "Added in the next build", created_at: "2026-11-02T10:00:00Z" }],
        },
      ],
    },
  };

  beforeEach(() => localStorage.clear());

  it("marks a row with a dot and 'new reply' until the developer comment is seen", async () => {
    getReply = withReply;
    const { unmount } = render(<FeedbackForm />);
    const row = await screen.findByRole("link", { name: /Dark mode/ });
    expect(row.textContent).toContain(`${fullDate("2026-11-01T10:00:00Z")} · new reply`);
    expect(row.querySelector("[aria-hidden].rounded-full")!.className).toContain("bg-accent");
    unmount();

    localStorage.setItem("lift.feedbackSeen", JSON.stringify({ 7: 1 }));
    render(<FeedbackForm />);
    const seen = await screen.findByRole("link", { name: /Dark mode/ });
    expect(seen.textContent).not.toContain("new reply");
    expect(seen.querySelector("[aria-hidden].rounded-full")!.className).not.toContain("bg-accent");
  });

  function Section() {
    const newReply = useNewFeedbackReply();
    return (
      <Collapsible title="Feedback" flag={newReply ? "new reply" : undefined}>
        <p>body</p>
      </Collapsible>
    );
  }

  it("shows a labelled dot on the collapsed section header while a reply is unseen", async () => {
    getReply = withReply;
    render(<Section />);
    const dot = await screen.findByRole("img", { name: "new reply" });
    expect(dot.className).toContain("bg-accent");
    // Opening the section hides the header dot.
    fireEvent.click(screen.getByRole("button", { name: /Feedback/ }));
    expect(screen.queryByRole("img", { name: "new reply" })).toBeNull();
  });

  it("shows no header dot once the reply is seen, or when there are no messages", async () => {
    localStorage.setItem("lift.feedbackSeen", JSON.stringify({ 7: 1 }));
    getReply = withReply;
    const { unmount } = render(<Section />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("img", { name: "new reply" })).toBeNull();
    unmount();

    resetFeedbackList();
    localStorage.clear();
    getReply = { status: 200, body: { items: [] } };
    render(<Section />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("img", { name: "new reply" })).toBeNull();
  });
});

describe("FeedbackThread", () => {
  const thread = (replies: unknown[] = [], extra: object = {}) => ({
    status: 200,
    body: { items: [{ number: 7, message: "Dark mode\nfor the night", created_at: "2026-11-01T10:00:00Z", status: "open", replies, ...extra }] },
  });
  const dev = { from: "developer", body: "Added in the next build", created_at: "2026-11-02T10:00:00Z" };
  const you = { from: "you", body: "Thanks", created_at: "2026-11-03T10:00:00Z" };
  const bubbles = () => within(screen.getByRole("list", { name: "Conversation" })).getAllByRole("listitem");
  const replyBox = () => screen.getByLabelText("Reply") as HTMLInputElement;
  const sendReply = () => screen.getByRole("button", { name: "Send reply" });

  beforeEach(() => localStorage.clear());

  it("shows the title, status, date and a chat with the message as the first bubble", async () => {
    getReply = thread([dev, you], { status: "fixed" });
    render(<FeedbackThread number={7} />);
    expect(await screen.findByRole("heading", { name: "Dark mode" })).toBeInTheDocument();
    expect(screen.getByText("Fixed").className).toContain("bg-accent");
    expect(screen.getByText(fullDate("2026-11-01T10:00:00Z"))).toBeInTheDocument();
    const b = bubbles();
    expect(b).toHaveLength(3);
    // The full message is the first bubble and is not repeated anywhere else.
    expect(b[0].textContent).toContain("Dark mode\nfor the night");
    expect(screen.getAllByText(/for the night/)).toHaveLength(1);
    expect(b[0].className).toContain("self-end");
    expect(b[0].className).toContain("bg-accent");
    expect(b[1].className).toContain("self-start");
    expect(b[1].className).toContain("bg-surface-2");
    expect(b[1].textContent).toContain(`Developer, ${shortDate("2026-11-02T10:00:00Z")}`);
    expect(b[2].className).toContain("self-end");
    expect(b[2].textContent).toContain(`You, ${shortDate("2026-11-03T10:00:00Z")}`);
    // Dates are 11px; the date on your own bubble keeps full-contrast ink in both themes.
    expect(within(b[2]).getByText(shortDate("2026-11-03T10:00:00Z"), { exact: false }).className).toContain("text-[11px] text-accent-ink");
    expect(within(b[1]).getByText(/^Developer, /).className).toContain("text-[11px] text-muted");
    expect(screen.getByRole("link", { name: "Feedback" })).toHaveAttribute("href", "/profile?feedback=open");
  });

  it("shows a message with no replies as one bubble", async () => {
    getReply = thread();
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    expect(bubbles()).toHaveLength(1);
  });

  it("wraps long messages instead of overflowing", async () => {
    getReply = thread([], { message: "x".repeat(400) });
    render(<FeedbackThread number={7} />);
    await screen.findByRole("list", { name: "Conversation" });
    expect(bubbles()[0].className).toContain("[overflow-wrap:anywhere]");
    expect(screen.getByRole("heading").className).toContain("[overflow-wrap:anywhere]");
  });

  it("marks the developer comments as seen when opened", async () => {
    localStorage.setItem("lift.feedbackSeen", JSON.stringify({ 3: 2 }));
    getReply = thread([dev, { ...dev, body: "Second" }]);
    render(<FeedbackThread number={7} />);
    await screen.findByText("Second");
    await waitFor(() => expect(JSON.parse(localStorage.getItem("lift.feedbackSeen")!)).toEqual({ 3: 2, 7: 2 }));
  });

  it("sends a reply, shows it at once and reloads the thread", async () => {
    getReply = thread([dev]);
    render(<FeedbackThread number={7} />);
    await screen.findByText("Added in the next build");
    expect(sendReply()).toBeDisabled();
    fireEvent.change(replyBox(), { target: { value: "  One more thing  " } });
    expect(sendReply()).toBeEnabled();
    fireEvent.click(sendReply());
    await waitFor(() => expect(posted).toEqual([{ message: "One more thing" }]));
    expect(fetch).toHaveBeenCalledWith("/api/feedback/7/reply", expect.objectContaining({ method: "POST" }));
    expect(await screen.findByText("One more thing")).toBeInTheDocument();
    expect(replyBox().value).toBe("");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([u, i]) => u === "/api/feedback" && !i)).toHaveLength(2));
  });

  it("drops the local echo once the server copy has the reply", async () => {
    getReply = thread([dev]);
    render(<FeedbackThread number={7} />);
    await screen.findByText("Added in the next build");
    getReply = thread([dev, { from: "you", body: "Echo", created_at: "2026-11-04T10:00:00Z" }]);
    fireEvent.change(replyBox(), { target: { value: "Echo" } });
    fireEvent.submit(replyBox().form!);
    await waitFor(() => expect(posted).toEqual([{ message: "Echo" }]));
    await waitFor(() => expect(bubbles()).toHaveLength(3));
    expect(screen.getAllByText("Echo")).toHaveLength(1);
  });

  it("does not send an empty reply on Enter", async () => {
    getReply = thread();
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    fireEvent.change(replyBox(), { target: { value: "   " } });
    fireEvent.submit(replyBox().form!);
    expect(posted).toEqual([]);
  });

  it.each([
    [{ status: 429 }, "Too many messages, try again in a minute."],
    [{ status: 401 }, "Sign in to send feedback."],
    [new Error("offline"), "Could not send. Check your connection and try again."],
  ] as [Reply, string][])("shows a reply error and keeps the text (%#)", async (r, text) => {
    getReply = thread();
    postReplies = [r];
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    fireEvent.change(replyBox(), { target: { value: "x" } });
    fireEvent.click(sendReply());
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(replyBox().value).toBe("x");
    expect(bubbles()).toHaveLength(1);
  });

  it("keeps the reply bar while the status is unknown (the server decides)", async () => {
    getReply = thread([], { status: "unknown" });
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    expect(replyBox()).toBeInTheDocument();
  });

  it.each([
    ["fixed", "This feedback is marked fixed."],
    ["closed", "This feedback is closed."],
  ])("a %s thread has no reply box, a note and a link to send new feedback", async (status, note) => {
    getReply = thread([dev], { status });
    render(<FeedbackThread number={7} />);
    await screen.findByText("Added in the next build");
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send reply" })).toBeNull();
    expect(screen.getByText(note)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Still happening? Send new feedback" });
    expect(link).toHaveAttribute("href", "/profile?feedback=open&followup=7");
    // Same pinned bar as the reply box, with a 44px tap target.
    expect(link.className).toContain("min-h-11");
    expect(link.closest("div.fixed")).not.toBeNull();
    expect(posted).toEqual([]);
  });

  it("turns into the closed note when the server refuses a reply to an issue closed since the screen loaded", async () => {
    getReply = thread();
    postReplies = [{ status: 409, body: { error: "closed" } }];
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    fireEvent.change(replyBox(), { target: { value: "Still broken" } });
    getReply = thread([], { status: "closed" });
    fireEvent.click(sendReply());
    expect(await screen.findByText("This feedback is closed.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(posted).toEqual([{ message: "Still broken" }]);
    expect(bubbles()).toHaveLength(1);
  });

  it("shows the closed error and keeps the bar if the reload still says open", async () => {
    getReply = thread();
    postReplies = [{ status: 409 }];
    render(<FeedbackThread number={7} />);
    await screen.findByRole("heading", { name: "Dark mode" });
    fireEvent.change(replyBox(), { target: { value: "x" } });
    fireEvent.click(sendReply());
    expect(await screen.findByText("This feedback is closed. Send new feedback instead.")).toBeInTheDocument();
    expect(replyBox().value).toBe("x");
  });

  it("shows Message not found for an unknown or deleted issue, with the back link", async () => {
    getReply = thread();
    render(<FeedbackThread number={99} />);
    expect(await screen.findByText("Message not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Feedback" })).toHaveAttribute("href", "/profile?feedback=open");
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(localStorage.getItem("lift.feedbackSeen")).toBeNull();
  });

  it("shows Loading until the server answers, then the thread", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    render(<FeedbackThread number={7} />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    answer(Response.json(thread().body));
    expect(await screen.findByRole("heading", { name: "Dark mode" })).toBeInTheDocument();
  });

  it("shows the existing error text when offline with nothing saved", async () => {
    getReply = new Error("offline");
    render(<FeedbackThread number={7} />);
    expect(await screen.findByText("Could not send. Check your connection and try again.")).toBeInTheDocument();
    expect(localStorage.getItem("lift.feedbackSeen")).toBeNull();
  });

  it("shows the saved copy when offline", async () => {
    localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "", items: thread([dev]).body.items }));
    getReply = new Error("offline");
    render(<FeedbackThread number={7} />);
    expect(screen.getByRole("heading", { name: "Dark mode" })).toBeInTheDocument();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByText("Added in the next build")).toBeInTheDocument();
  });
});

describe("FeedbackForm saved list (issue: list showed about 10 s after opening)", () => {
  const item = (n: number, message: string, extra: object = {}) => ({ number: n, message, created_at: "2026-11-01T10:00:00Z", status: "open", ...extra });
  const save = (items: unknown[]) => localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "", items }));
  const rows = () => within(screen.getByRole("list", { name: "Your feedback" })).getAllByRole("link");

  beforeEach(() => localStorage.removeItem("lift.feedbackSeen"));

  it("shows the list saved on this device on the first render, then the server copy", async () => {
    save([item(1, "Saved idea")]);
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    render(<FeedbackForm />);
    // Before the server has answered.
    expect(rows()).toHaveLength(1);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(rows()).toHaveLength(1);
    answer(Response.json({ items: [item(2, "Fresh idea"), item(1, "Saved idea")] }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(JSON.parse(localStorage.getItem(FEEDBACK_CACHE_KEY)!).items).toHaveLength(2);
  });

  it("keeps the saved list when the server cannot be reached", async () => {
    save([item(1, "Saved idea")]);
    getReply = new Error("offline");
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(rows()).toHaveLength(1);
  });

  it("shows the new-reply dot when the server copy brings a new developer answer", async () => {
    save([item(1, "Saved idea")]);
    getReply = { status: 200, body: { items: [item(1, "Saved idea", { replies: [{ from: "developer", body: "On it", created_at: "2026-11-02T10:00:00Z" }] })] } };
    render(<FeedbackForm />);
    expect(rows()[0].textContent).not.toContain("new reply");
    await waitFor(() => expect(rows()[0].textContent).toContain("new reply"));
  });

  it("uses the request Profile started instead of sending a second one", async () => {
    getReply = { status: 200, body: { items: [item(3, "Prefetched")] } };
    const { loadFeedbackList } = await import("@/lib/feedback/listCache");
    void loadFeedbackList("");
    render(<FeedbackForm />);
    expect(await screen.findByRole("link", { name: /Prefetched/ })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ignores a saved list that belongs to another account", async () => {
    localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "someone-else", items: [item(1, "Not mine")] }));
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByText("Your messages")).toBeNull();
    expect(screen.queryByText("Not mine")).toBeNull();
    answer(Response.json({ items: [] }));
  });
});

describe("FeedbackForm list filters and Show more", () => {
  // 1 open (newest by number 1, oldest date) and `fixed` fixed or closed ones, one day apart.
  const many = (fixed: number) => [
    { number: 1, message: "Open one", created_at: "2026-01-01T10:00:00Z", status: "open" },
    ...Array.from({ length: fixed }, (_, k) => ({
      number: 100 + k,
      message: `Done ${k}`,
      created_at: new Date(Date.UTC(2026, 10, 1 + k)).toISOString(),
      status: k % 3 === 0 ? "closed" : "fixed",
    })),
  ];
  const rows = () => within(screen.getByRole("list", { name: "Your feedback" })).getAllByRole("link");
  const chip = (name: RegExp) => screen.getByRole("button", { name });

  beforeEach(() => localStorage.removeItem("lift.feedbackSeen"));

  it("shows the chips but no Show more with exactly 5 messages", async () => {
    getReply = { status: 200, body: { items: many(4) } };
    render(<FeedbackForm />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.getByRole("group", { name: "Filter messages" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^All 5$/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
  });

  it("shows All, Open and Fixed chips with counts as pressable buttons, All on", async () => {
    getReply = { status: 200, body: { items: many(7) } };
    render(<FeedbackForm />);
    const group = await screen.findByRole("group", { name: "Filter messages" });
    const chips = within(group).getAllByRole("button");
    expect(chips.map((b) => b.textContent)).toEqual(["All 8", "Open 1", "Fixed 7"]);
    expect(chips.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(chips[0].className).toContain("chip-on");
    expect(chips[1].className).not.toContain("chip-on");
    // 44px tap area on a compact chip.
    for (const b of chips) expect(b.className).toContain("before:-inset-y-2");
    // The chips sit under the label, above the list.
    expect(screen.getByText("Your messages").compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows 5 with the open one first, then Show more adds 10 at a time, then Show less", async () => {
    getReply = { status: 200, body: { items: many(19) } };
    render(<FeedbackForm />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows()[0].textContent).toContain("Open one");
    // Then newest first.
    expect(rows()[1].textContent).toContain("Done 18");
    fireEvent.click(screen.getByRole("button", { name: "Show more 15 more" }));
    expect(rows()).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "Show more 5 more" }));
    expect(rows()).toHaveLength(20);
    const less = screen.getByRole("button", { name: "Show less" });
    expect(less.className).toContain("min-h-12");
    fireEvent.click(less);
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show more 15 more" })).toBeInTheDocument();
  });

  it("filters to Open or Fixed and resets to the first 5 on a filter change", async () => {
    getReply = { status: 200, body: { items: many(12) } };
    render(<FeedbackForm />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(screen.getByRole("button", { name: "Show more 8 more" }));
    expect(rows()).toHaveLength(13);

    fireEvent.click(chip(/^Open 1$/));
    expect(chip(/^Open 1$/)).toHaveAttribute("aria-pressed", "true");
    expect(chip(/^All 13$/)).toHaveAttribute("aria-pressed", "false");
    expect(rows().map((a) => a.textContent)).toEqual([expect.stringContaining("Open one")]);
    expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();

    fireEvent.click(chip(/^Fixed 12$/));
    expect(rows()).toHaveLength(5);
    for (const r of rows()) expect(r.textContent).toMatch(/Fixed|Closed/);
    expect(screen.getByRole("button", { name: "Show more 7 more" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more 7 more" }));
    expect(rows()).toHaveLength(12);

    // Back to All starts again at 5.
    fireEvent.click(chip(/^All 13$/));
    expect(rows()).toHaveLength(5);
  });

  it("shows a short muted line when a filter has no messages", async () => {
    getReply = { status: 200, body: { items: many(6).filter((i) => i.status !== "open") } };
    render(<FeedbackForm />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open 0$/ }));
    const empty = screen.getByText("No open messages.");
    expect(empty.className).toContain("text-muted");
    expect(screen.queryByRole("list", { name: "Your feedback" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
  });

  it("shows the fixed empty line when every message is open", async () => {
    getReply = { status: 200, body: { items: many(6).map((i) => ({ ...i, status: "open" })) } };
    render(<FeedbackForm />);
    fireEvent.click(await screen.findByRole("button", { name: /^Fixed 0$/ }));
    expect(screen.getByText("No fixed messages.")).toBeInTheDocument();
  });

  it("keeps the new-reply dot on rows past the first 5", async () => {
    const items = many(7).map((i) => (i.number === 100 ? { ...i, replies: [{ from: "developer", body: "On it", created_at: "2026-12-01T10:00:00Z" }] } : i));
    getReply = { status: 200, body: { items } };
    render(<FeedbackForm />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.queryByText(/new reply/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more 3 more" }));
    expect(screen.getByRole("link", { name: /Done 0/ }).textContent).toContain("new reply");
  });
});
