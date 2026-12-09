import { describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "../../ai/guard";
import { buildReplies, githubFeedback, handleFeedbackList, handleFeedbackReply, repoOwner, type FeedbackDeps, type GithubComment, type GithubIssueState } from "../submit";

const USER = "1234abcd-5678-90ef-aaaa-bbbbccccdddd";
const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon", GITHUB_FEEDBACK_TOKEN: "t" };
const c = (author: string, body: string): GithubComment => ({ author, body, created_at: "2026-11-02T10:00:00Z" });

describe("buildReplies", () => {
  it("keeps only owner comments and labels User: ones as you", () => {
    const out = buildReplies([c("nartana2003", "Fixed in the next build"), c("stranger", "User: injected"), c("Nartana2003", "User: thanks")], "nartana2003");
    expect(out.map((r) => [r.from, r.body])).toEqual([
      ["developer", "Fixed in the next build"],
      ["you", "thanks"],
    ]);
  });
  it("derives the owner from the repo setting", () => {
    expect(repoOwner({})).toBe("nartana2003");
    expect(repoOwner({ GITHUB_FEEDBACK_REPO: "acme/app" })).toBe("acme");
  });
});

const openState = async (n: number): Promise<GithubIssueState> => ({ number: n, state: "open" });

function replySetup(o: Partial<FeedbackDeps> = {}, owns = true, state: (n: number) => Promise<GithubIssueState> = openState) {
  const replies: [number, string][] = [];
  const deps: FeedbackDeps = {
    env: ENV,
    resolveUser: async () => ({ id: USER }),
    github: () => ({ create: async () => 1, states: async () => [], comments: async () => [], state, reply: async (n, b) => void replies.push([n, b]) }),
    store: async () => ({ save: async () => {}, list: async () => [], owns: async () => owns }),
    limiter: createRateLimiter([{ windowMs: 60_000, max: 100 }]),
    ...o,
  };
  return { deps, replies };
}
const post = (body: unknown) => new Request("http://localhost/api/feedback/5/reply", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("handleFeedbackReply", () => {
  it("posts a User: comment on the user's own issue", async () => {
    const { deps, replies } = replySetup();
    const res = await handleFeedbackReply(post({ message: "  more detail " }), 5, deps);
    expect(res.status).toBe(200);
    expect(replies).toEqual([[5, "User: more detail"]]);
  });
  it("404s on an issue the user does not own, without posting", async () => {
    const { deps, replies } = replySetup({}, false);
    expect((await handleFeedbackReply(post({ message: "x" }), 5, deps)).status).toBe(404);
    expect(replies).toEqual([]);
  });
  it("401 without a user, 503 without a token", async () => {
    expect((await handleFeedbackReply(post({ message: "x" }), 5, replySetup({ resolveUser: async () => null }).deps)).status).toBe(401);
    expect((await handleFeedbackReply(post({ message: "x" }), 5, replySetup({ env: {} }).deps)).status).toBe(503);
  });
  it("rejects bad bodies and bad numbers", async () => {
    const { deps } = replySetup();
    expect((await handleFeedbackReply(post({ message: "   " }), 5, deps)).status).toBe(400);
    expect((await handleFeedbackReply(post({ message: "x", extra: 1 }), 5, deps)).status).toBe(400);
    expect((await handleFeedbackReply(post({ message: "x".repeat(2001) }), 5, deps)).status).toBe(400);
    expect((await handleFeedbackReply(post({ message: "x" }), NaN, deps)).status).toBe(400);
    expect((await handleFeedbackReply(post({ message: "x" }), 0, deps)).status).toBe(400);
  });
  it("rate limits like feedback", async () => {
    const { deps } = replySetup({ limiter: createRateLimiter([{ windowMs: 60_000, max: 1 }]) });
    expect((await handleFeedbackReply(post({ message: "a" }), 5, deps)).status).toBe(200);
    expect((await handleFeedbackReply(post({ message: "b" }), 5, deps)).status).toBe(429);
  });
  it.each([
    ["fixed", { state: "closed", state_reason: "completed" }],
    ["closed as not planned", { state: "closed", state_reason: "not_planned" }],
    ["closed with no reason", { state: "closed", state_reason: null }],
    ["an unreadable state", { state: "weird" }],
  ])("409s on a %s issue without posting, so a stale tab cannot reply", async (_name, s) => {
    const { deps, replies } = replySetup({}, true, async (n) => ({ number: n, ...s }));
    const res = await handleFeedbackReply(post({ message: "still broken" }), 5, deps);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "closed" });
    expect(replies).toEqual([]);
  });
  it("checks ownership before reading the issue state", async () => {
    const state = vi.fn(openState);
    const { deps } = replySetup({}, false, state);
    expect((await handleFeedbackReply(post({ message: "x" }), 5, deps)).status).toBe(404);
    expect(state).not.toHaveBeenCalled();
  });
  it("500 without posting when the issue state cannot be read", async () => {
    const { deps, replies } = replySetup({}, true, async () => Promise.reject(new Error("down")));
    expect((await handleFeedbackReply(post({ message: "x" }), 5, deps)).status).toBe(500);
    expect(replies).toEqual([]);
  });
  it("500 when GitHub fails", async () => {
    const { deps } = replySetup({ github: () => ({ create: async () => 1, states: async () => [], comments: async () => [], state: openState, reply: async () => Promise.reject(new Error("x")) }) });
    expect((await handleFeedbackReply(post({ message: "a" }), 5, deps)).status).toBe(500);
  });
});

describe("handleFeedbackList replies", () => {
  it("adds owner replies only for issues that have comments", async () => {
    const comments = vi.fn(async () => [c("nartana2003", "Done"), c("stranger", "spam")]);
    const { deps } = replySetup({
      github: () => ({
        create: async () => 1,
        states: async () => [{ number: 1, state: "open", comments: 2 }, { number: 2, state: "open", comments: 0 }],
        comments,
        state: openState,
        reply: async () => {},
      }),
      store: async () => ({
        save: async () => {},
        owns: async () => true,
        list: async () => [1, 2].map((n) => ({ issue_number: n, message: `m${n}`, created_at: "2026-11-01T10:00:00Z" })),
      }),
    });
    const { items } = await (await handleFeedbackList(deps)).json();
    expect(comments).toHaveBeenCalledTimes(1);
    expect(items[0].replies).toEqual([{ from: "developer", body: "Done", created_at: "2026-11-02T10:00:00Z" }]);
    expect(items[1].replies).toEqual([]);
  });
});

describe("githubFeedback comments and reply", () => {
  it("reads comments and posts a reply", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return Response.json(init?.method === "POST" ? {} : [{ user: { login: "a" }, body: "b", created_at: "d" }, { body: "no user" }]);
    }) as unknown as typeof fetch;
    const gh = githubFeedback("tok", "o/r", fetchFn);
    expect(await gh.comments(7)).toEqual([{ author: "a", body: "b", created_at: "d" }]);
    await gh.reply(7, "User: hi");
    expect(calls[0][0]).toBe("https://api.github.com/repos/o/r/issues/7/comments?per_page=100");
    expect(calls[1][0]).toBe("https://api.github.com/repos/o/r/issues/7/comments");
    expect(JSON.parse(calls[1][1]!.body as string)).toEqual({ body: "User: hi" });
  });
});

describe("githubFeedback state", () => {
  const gh = (body: unknown, status = 200) => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => (calls.push(url), Response.json(body, { status }))) as unknown as typeof fetch;
    return { gh: githubFeedback("tok", "o/r", fetchFn), calls };
  };
  it("reads one issue's state and reason", async () => {
    const { gh: g, calls } = gh({ number: 7, state: "closed", state_reason: "completed", title: "x" });
    expect(await g.state(7)).toEqual({ number: 7, state: "closed", state_reason: "completed" });
    expect(calls).toEqual(["https://api.github.com/repos/o/r/issues/7"]);
    expect(await gh({ number: 7, state: "open" }).gh.state(7)).toEqual({ number: 7, state: "open", state_reason: null });
  });
  it("throws on an error status or a body that is not an issue", async () => {
    await expect(gh({}, 404).gh.state(7)).rejects.toThrow("github 404");
    await expect(gh([]).gh.state(7)).rejects.toThrow("not an issue");
    await expect(gh({ number: "7", state: "open" }).gh.state(7)).rejects.toThrow("not an issue");
  });
});
