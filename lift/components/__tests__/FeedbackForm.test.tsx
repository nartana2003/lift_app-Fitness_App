// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { FeedbackForm, FEEDBACK_MAX } from "@/components/FeedbackForm";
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

  it("lists past feedback with its status", async () => {
    getReply = {
      status: 200,
      body: {
        items: [
          { number: 2, message: "Timer sound\nmore detail", created_at: "2026-11-02T10:00:00Z", status: "fixed" },
          { number: 1, message: "Dark mode", created_at: "2026-11-01T10:00:00Z", status: "open" },
          { number: 3, message: "Old idea", created_at: "2026-10-01T10:00:00Z", status: "unknown" },
        ],
      },
    };
    render(<FeedbackForm />);
    fireEvent.click(await screen.findByRole("button", { name: /Your feedback \(3\)/ }));
    const list = await screen.findByRole("list", { name: "Your feedback" });
    expect(list.textContent).toContain("Timer sound");
    expect(list.textContent).not.toContain("more detail");
    expect(screen.getByText("Fixed").className).toContain("chip-on");
    expect(screen.getByText("Open").className).not.toContain("chip-on");
    expect(screen.getByText("Status unavailable")).toBeInTheDocument();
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
    expect(await screen.findByRole("button", { name: /Your feedback \(1\)/ })).toBeInTheDocument();
  });
});

describe("FeedbackForm conversation", () => {
  const withReply = (n = 1) => ({
    status: 200,
    body: {
      items: [
        {
          number: 7,
          message: "Dark mode",
          created_at: "2026-11-01T10:00:00Z",
          status: "fixed",
          replies: [
            { from: "developer", body: "Added in the next build", created_at: "2026-11-02T10:00:00Z" },
            ...(n > 1 ? [{ from: "developer", body: "Second", created_at: "2026-11-03T10:00:00Z" }] : []),
            { from: "you", body: "Thanks", created_at: "2026-11-03T10:00:00Z" },
          ],
        },
      ],
    },
  });

  beforeEach(() => localStorage.clear());

  it("stays collapsed when nothing is new, and opens by itself when the developer answered", async () => {
    localStorage.setItem("lift.feedbackSeen", JSON.stringify({ 7: 1 }));
    getReply = withReply();
    const { unmount } = render(<FeedbackForm />);
    expect(await screen.findByRole("button", { name: /Your feedback \(1\)/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Your feedback" })).toBeNull();
    unmount();

    localStorage.clear();
    render(<FeedbackForm />);
    expect(await screen.findByRole("list", { name: "Your feedback" })).toBeInTheDocument();
    expect(screen.getByText("New reply")).toBeInTheDocument();
  });

  it("shows the thread on expand, remembers it as seen, and sends a reply", async () => {
    getReply = withReply();
    render(<FeedbackForm />);
    fireEvent.click(await screen.findByRole("button", { name: /Dark mode/ }));
    expect(screen.getByText("Added in the next build")).toBeInTheDocument();
    expect(screen.getByText(/^Developer -/)).toBeInTheDocument();
    expect(screen.getByText(/^You -/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("lift.feedbackSeen")!)).toEqual({ 7: 1 });

    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "One more thing" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(posted).toEqual([{ message: "One more thing" }]));
    expect(await screen.findByText("One more thing")).toBeInTheDocument();
  });

  it("shows a reply error", async () => {
    getReply = withReply();
    postReplies = [{ status: 429 }];
    render(<FeedbackForm />);
    fireEvent.click(await screen.findByRole("button", { name: /Dark mode/ }));
    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(await screen.findByText("Too many messages, try again in a minute.")).toBeInTheDocument();
  });
});

describe("FeedbackForm saved list (issue: list showed about 10 s after opening)", () => {
  const item = (n: number, message: string, extra: object = {}) => ({ number: n, message, created_at: "2026-11-01T10:00:00Z", status: "open", ...extra });
  const save = (items: unknown[]) => localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "", items }));

  beforeEach(() => localStorage.removeItem("lift.feedbackSeen"));

  it("shows the list saved on this device on the first render, then the server copy", async () => {
    save([item(1, "Saved idea")]);
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    render(<FeedbackForm />);
    // Before the server has answered.
    expect(screen.getByRole("button", { name: /Your feedback \(1\)/ })).toBeInTheDocument();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /Your feedback \(1\)/ })).toBeInTheDocument();
    answer(Response.json({ items: [item(2, "Fresh idea"), item(1, "Saved idea")] }));
    expect(await screen.findByRole("button", { name: /Your feedback \(2\)/ })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(FEEDBACK_CACHE_KEY)!).items).toHaveLength(2);
  });

  it("keeps the saved list when the server cannot be reached", async () => {
    save([item(1, "Saved idea")]);
    getReply = new Error("offline");
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /Your feedback \(1\)/ })).toBeInTheDocument();
  });

  it("opens the list when the server copy brings a new developer answer", async () => {
    save([item(1, "Saved idea")]);
    getReply = { status: 200, body: { items: [item(1, "Saved idea", { replies: [{ from: "developer", body: "On it", created_at: "2026-11-02T10:00:00Z" }] })] } };
    render(<FeedbackForm />);
    expect(screen.getByRole("button", { name: /Your feedback \(1\)/ })).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByText("New reply")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Your feedback \(1\)/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("uses the request Profile started instead of sending a second one", async () => {
    getReply = { status: 200, body: { items: [item(3, "Prefetched")] } };
    const { loadFeedbackList } = await import("@/lib/feedback/listCache");
    void loadFeedbackList("");
    render(<FeedbackForm />);
    expect(await screen.findByRole("button", { name: /Your feedback \(1\)/ })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ignores a saved list that belongs to another account", async () => {
    localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "someone-else", items: [item(1, "Not mine")] }));
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    render(<FeedbackForm />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByText(/Your feedback/)).toBeNull();
    answer(Response.json({ items: [] }));
  });
});
