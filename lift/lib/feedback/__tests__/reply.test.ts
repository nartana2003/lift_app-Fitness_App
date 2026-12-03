import { describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "../../ai/guard";
import { buildReplies, githubFeedback, handleFeedbackList, handleFeedbackReply, repoOwner, type FeedbackDeps, type GithubComment } from "../submit";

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

function replySetup(o: Partial<FeedbackDeps> = {}, owns = true) {
  const replies: [number, string][] = [];
  const deps: FeedbackDeps = {
    env: ENV,
    resolveUser: async () => ({ id: USER }),
    github: () => ({ create: async () => 1, states: async () => [], comments: async () => [], reply: async (n, b) => void replies.push([n, b]) }),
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
  it("500 when GitHub fails", async () => {
    const { deps } = replySetup({ github: () => ({ create: async () => 1, states: async () => [], comments: async () => [], reply: async () => Promise.reject(new Error("x")) }) });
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
