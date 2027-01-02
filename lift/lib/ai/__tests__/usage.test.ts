import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: vi.fn(), reportFailure: vi.fn(), supabaseAdmin: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("../../monitoring/report", () => ({ reportFailure: mocks.reportFailure }));
vi.mock("../../supabase/server", () => ({ supabaseAdmin: mocks.supabaseAdmin }));

import { POST as logFood } from "@/app/api/ai/log-food/route";
import { runAi, setAiClientFactory, type AiClient, type AiMessage } from "../client";
import { setAiRateLimiter, setAiUserResolver } from "../guard";
import { aiOk, withAiClient, withCoachAiClient } from "../respond";
import { aiCallRow } from "../usage";

const USER = "11111111-1111-4111-8111-111111111111";
const ask = { messages: [{ role: "user" as const, content: "my secret prompt" }] };
const answer = (p: Record<string, unknown> = {}) =>
  ({
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: "my secret answer" }],
    stop_reason: "end_turn",
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 30,
      cache_read_input_tokens: 40,
      server_tool_use: { web_search_requests: 2, web_fetch_requests: 9 },
    },
    ...p,
  }) as unknown as AiMessage;
const client = (reply: AiMessage | Error): AiClient => ({
  createMessage: async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  },
});

type Row = ReturnType<typeof aiCallRow>;
const rows: Row[] = [];
/** A database whose insert answers with `result`. */
const database = (result: () => Promise<{ error: { code: string } | null }>) =>
  ({
    from: (table: string) => ({
      insert: (row: Row) => {
        expect(table).toBe("ai_calls");
        rows.push(row);
        return { abortSignal: result };
      },
    }),
  }) as unknown as SupabaseClient;
/** Waits for every save handed to after(). */
const saves = () => Promise.all(mocks.after.mock.calls.map(([p]) => p));

beforeEach(() => {
  vi.resetAllMocks();
  rows.length = 0;
  mocks.supabaseAdmin.mockReturnValue(database(async () => ({ error: null })));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
});
afterEach(() => {
  vi.unstubAllEnvs();
  setAiClientFactory(null);
  setAiUserResolver(null);
  setAiRateLimiter(null);
});

describe("aiCallRow", () => {
  it("takes the model and counts from the answer", () => {
    expect(aiCallRow({ feature: "summary", outcome: "ok", durationMs: 12.6, userId: USER, message: answer({ model: "claude-opus-4-8" }) })).toEqual({
      user_id: USER,
      feature: "summary",
      model: "claude-opus-4-8",
      outcome: "ok",
      input_tokens: 100,
      output_tokens: 20,
      cache_write_tokens: 30,
      cache_read_tokens: 40,
      web_searches: 2,
      duration_ms: 13,
    });
  });

  it("counts missing cache and search numbers as 0", () => {
    const usage = { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: null, cache_read_input_tokens: null, server_tool_use: null };
    expect(aiCallRow({ feature: "x", outcome: "ok", durationMs: 1, message: answer({ usage }) })).toMatchObject({
      cache_write_tokens: 0,
      cache_read_tokens: 0,
      web_searches: 0,
      user_id: null,
    });
  });

  it("has no model or counts without an answer, and no negative time", () => {
    expect(aiCallRow({ feature: "x", outcome: "error", durationMs: -5 })).toMatchObject({ model: null, input_tokens: null, web_searches: null, duration_ms: 0 });
  });
});

describe("runAi", () => {
  it("saves one row per call with its outcome", async () => {
    const cases: [AiMessage | Error, string][] = [
      [answer(), "ok"],
      [answer({ stop_reason: "refusal" }), "refused"],
      [answer({ stop_reason: "max_tokens" }), "truncated"],
      [answer({ stop_reason: "schema_enforcement_failed" }), "schema_failed"],
      [new Anthropic.RateLimitError(429, undefined, "x", new Headers()), "rate_limited"],
      [new Anthropic.AuthenticationError(401, undefined, "x", new Headers()), "key_rejected"],
      [new Anthropic.APIConnectionError({ message: "x" }), "no_connection"],
      [new Error("my secret prompt"), "error"],
    ];
    for (const [reply] of cases) await runAi(client(reply), ask, "summary");
    await saves();
    expect(rows.map((r) => r.outcome)).toEqual(cases.map(([, outcome]) => outcome));
    expect(rows.map((r) => r.input_tokens)).toEqual([100, 100, 100, 100, null, null, null, null]);
    expect(rows.every((r) => r.feature === "summary")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("secret");
  });

  it("saves a reply that is not a message as an error with no model or counts", async () => {
    for (const reply of ["<html>proxy page</html>", undefined]) {
      expect(await runAi(client(reply as unknown as AiMessage), ask, "summary")).toEqual({ ok: false, reason: "error" });
    }
    await saves();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ outcome: "error", model: null, input_tokens: null });
  });

  it("does not wait for the save", async () => {
    mocks.supabaseAdmin.mockReturnValue(database(() => new Promise(() => {})));
    expect((await runAi(client(answer()), ask, "summary")).ok).toBe(true);
    expect(mocks.after).toHaveBeenCalledOnce();
  });

  it("gives the same answer when the save fails, and reports it without data", async () => {
    const broken = [
      () => mocks.supabaseAdmin.mockReturnValue(database(async () => ({ error: { code: "PGRST205" } }))),
      () => mocks.supabaseAdmin.mockReturnValue(database(async () => Promise.reject(new Error("my secret")))),
      () => mocks.supabaseAdmin.mockImplementation(() => { throw new Error("my secret"); }),
    ];
    for (const breakIt of broken) {
      breakIt();
      expect(await runAi(client(answer()), ask, "summary")).toMatchObject({ ok: true, text: "my secret answer" });
      await saves();
    }
    expect(mocks.reportFailure.mock.calls).toEqual([
      ["usage", { table: "ai_calls", code: "PGRST205" }],
      ["usage", { table: "ai_calls" }],
      ["usage", { table: "ai_calls" }],
    ]);
  });

  it("still answers and saves when after() is not available", async () => {
    mocks.after.mockImplementation(() => { throw new Error("outside a request scope"); });
    expect((await runAi(client(answer()), ask, "summary")).ok).toBe(true);
    await vi.waitFor(() => expect(rows).toHaveLength(1));
  });

  it("saves nothing without the service role or without a key", async () => {
    await runAi(null, ask, "summary");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect((await runAi(client(answer()), ask, "summary")).ok).toBe(true);
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.supabaseAdmin).not.toHaveBeenCalled();
  });
});

describe("routes", () => {
  const env = () => ({ ANTHROPIC_API_KEY: "sk-ant-test", NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" });

  it("saves the signed-in user, and none in local-only mode", async () => {
    setAiClientFactory(() => client(answer()));
    setAiUserResolver(async () => ({ id: USER }));
    const route = async (c: AiClient) => aiOk((await runAi(c, ask, "summary")).ok);
    await withAiClient(route, env());
    await withAiClient(route, { ANTHROPIC_API_KEY: "sk-ant-test" });
    await saves();
    expect(rows.map((r) => r.user_id)).toEqual([USER, null]);
  });

  it("a Coach route saves its user, and nothing for an account outside the beta", async () => {
    setAiClientFactory(() => client(answer()));
    const route = async (c: AiClient) => aiOk((await runAi(c, ask, "review-setup")).ok);
    const coachEnv = { ...env(), COACH_BETA_EMAILS: "in@example.com" };
    setAiUserResolver(async () => ({ id: "outsider", email: "out@example.com" }));
    expect((await withCoachAiClient(route, coachEnv)).status).toBe(403);
    setAiUserResolver(async () => ({ id: USER, email: "in@example.com" }));
    expect((await withCoachAiClient(route, coachEnv)).status).toBe(200);
    await saves();
    expect(rows.map((r) => r.user_id)).toEqual([USER]);
  });

  it("log-food is saved under its own name", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    setAiClientFactory(() => client(answer()));
    setAiUserResolver(async () => ({ id: USER }));
    await logFood(new Request("http://test/api/ai/log-food", { method: "POST", body: JSON.stringify({ text: "two eggs" }) }));
    await saves();
    expect(rows).toMatchObject([{ feature: "log-food", user_id: USER, outcome: "ok" }]);
  });
});
