// QA tests for AI cost tracking (lib/ai/usage.ts). They use the real Supabase
// client with a stubbed network, so what is sent and how failures come back are
// the library's own behaviour, not a fake of it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ saves: [] as Promise<unknown>[], reportFailure: vi.fn() }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (p: Promise<unknown>) => void mocks.saves.push(p),
}));
vi.mock("../monitoring/report", () => ({ reportFailure: mocks.reportFailure }));

import { AI_MODEL, runAi, setAiClientFactory, type AiClient, type AiMessage } from "../ai/client";
import { createRateLimiter, setAiRateLimiter, setAiUserResolver } from "../ai/guard";
import { FOOD_MODEL } from "../ai/log-food";
import { aiOk, withAiClient } from "../ai/respond";

const ROOT = path.resolve(__dirname, "../..");
const SQL = readFileSync(path.join(ROOT, "supabase/migrations/0016_ai_calls.sql"), "utf8");
const SECRET = "zzsecretzz";

type Sent = { url: string; method: string; headers: Headers; body: Record<string, unknown> };
const sent: Sent[] = [];
let respond: (signal?: AbortSignal) => Promise<Response>;

const answer = (p: Record<string, unknown> = {}) =>
  ({
    id: `msg_${SECRET}`,
    model: "claude-sonnet-5-5",
    content: [
      { type: "thinking", thinking: SECRET, signature: SECRET },
      { type: "server_tool_use", id: "s1", name: "web_search", input: { query: SECRET } },
      { type: "text", text: `${SECRET} answer` },
    ],
    stop_reason: "end_turn",
    stop_details: { category: SECRET },
    usage: { input_tokens: 7, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: "standard" },
    ...p,
  }) as unknown as AiMessage;
const client = (reply: AiMessage | Error): AiClient => ({
  createMessage: async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  },
});
const ask = { system: SECRET, messages: [{ role: "user" as const, content: SECRET }] };
const env = {
  ANTHROPIC_API_KEY: "sk-ant-test",
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
};

beforeEach(() => {
  sent.length = 0;
  mocks.saves.length = 0;
  mocks.reportFailure.mockReset();
  respond = async () => new Response(null, { status: 201 });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", env.NEXT_PUBLIC_SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return respond(init?.signal ?? undefined);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAiClientFactory(null);
  setAiUserResolver(null);
  setAiRateLimiter(null);
});

const failures: (AiMessage | Error)[] = [
  answer({ stop_reason: "refusal" }),
  answer({ stop_reason: "max_tokens" }),
  answer({ stop_reason: "schema_enforcement_failed" }),
  new Anthropic.RateLimitError(429, { error: { message: SECRET } }, SECRET, new Headers()),
  new Anthropic.AuthenticationError(401, undefined, SECRET, new Headers()),
  new Anthropic.APIConnectionError({ message: SECRET }),
  new Anthropic.BadRequestError(400, { error: { message: SECRET } }, SECRET, new Headers()),
  new Error(SECRET),
];

/** Column names of ai_calls in the migration, with whether each may be left out. */
function columns() {
  const block = /create table public\.ai_calls \(\r?\n([\s\S]*?)\r?\n\);/.exec(SQL)![1];
  return block
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("--"))
    .map((l) => ({ name: l.trim().split(" ")[0], required: / not null/.test(l) && !/ default /.test(l) }));
}

describe("what goes over the network", () => {
  it("one POST per call, only known columns, no content, on every outcome", async () => {
    for (const reply of [answer(), answer({ stop_reason: "pause_turn" }), ...failures]) {
      await runAi(client(reply), ask, "summary");
    }
    await Promise.all(mocks.saves);
    expect(sent).toHaveLength(2 + failures.length);
    const cols = columns();
    for (const s of sent) {
      expect(s.method).toBe("POST");
      expect(new URL(s.url).pathname).toBe("/rest/v1/ai_calls");
      expect(new URL(s.url).search).toBe("");
      expect(s.headers.get("authorization")).toBe("Bearer service-key");
      expect(Object.keys(s.body).filter((k) => !cols.some((c) => c.name === k))).toEqual([]);
      for (const c of cols.filter((c) => c.required)) expect(s.body[c.name], c.name).not.toBeNull();
      expect(JSON.stringify(s.body)).not.toContain(SECRET);
    }
    expect(mocks.reportFailure.mock.calls.filter(([kind]) => kind === "usage")).toEqual([]);
  });

  it("a usage with only the required counts is saved as zeros, not dropped", async () => {
    await runAi(client(answer({ usage: { input_tokens: 0, output_tokens: 0 } })), ask, "x");
    await Promise.all(mocks.saves);
    expect(sent[0].body).toMatchObject({ input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0, web_searches: 0 });
  });

  it("a cron call (bare client) is saved without a user", async () => {
    await runAi(client(answer()), ask, "plateaus cron");
    await Promise.all(mocks.saves);
    expect(sent[0].body).toMatchObject({ user_id: null, feature: "plateaus cron" });
  });
});

const broken: [string, () => Promise<Response>][] = [
  ["table not migrated", async () => Response.json({ code: "PGRST205", message: SECRET }, { status: 404 })],
  ["foreign key: account just deleted", async () => Response.json({ code: "23503", message: SECRET }, { status: 409 })],
  ["gateway error page", async () => new Response(`<html>${SECRET}</html>`, { status: 502 })],
  ["service unavailable", async () => new Response("", { status: 503 })],
  ["network down", async () => Promise.reject(new TypeError(`fetch failed ${SECRET}`))],
];

describe("a failing database", () => {
  it.each(broken)("%s: same result, one attempt, reported without content", async (_, reply) => {
    const results = async () => Promise.all([answer(), ...failures].map((r) => runAi(client(r), ask, "summary")));
    const healthy = await results();
    await Promise.all(mocks.saves);
    mocks.saves.length = 0;
    sent.length = 0;
    mocks.reportFailure.mockReset();

    respond = reply;
    expect(await results()).toEqual(healthy);
    await expect(Promise.all(mocks.saves)).resolves.toBeDefined();
    expect(sent).toHaveLength(1 + failures.length); // no retries
    const usage = mocks.reportFailure.mock.calls.filter(([kind]) => kind === "usage");
    expect(usage).toHaveLength(1 + failures.length);
    expect(JSON.stringify(usage)).not.toContain(SECRET);
  });

  it("a hung insert does not delay the response and is given up after 5 s", async () => {
    respond = (signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    setAiClientFactory(() => client(answer()));
    setAiUserResolver(async () => ({ id: "u1" }));
    const started = Date.now();
    const res = await withAiClient(async (c) => aiOk(await runAi(c, ask, "summary").then((r) => r.ok)), env);
    expect(await res.json()).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
    await Promise.all(mocks.saves);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(4500);
    expect(took).toBeLessThan(9000);
    expect(mocks.reportFailure).toHaveBeenCalledWith("usage", expect.objectContaining({ table: "ai_calls" }));
  });

  it("no service role key, or the placeholder URL: nothing is sent or reported", async () => {
    for (const [key, value] of [["SUPABASE_SERVICE_ROLE_KEY", "   "], ["SUPABASE_SERVICE_ROLE_KEY", undefined], ["NEXT_PUBLIC_SUPABASE_URL", "https://YOUR-PROJECT.supabase.co"], ["NEXT_PUBLIC_SUPABASE_URL", undefined]] as const) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", env.NEXT_PUBLIC_SUPABASE_URL);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
      vi.stubEnv(key, value);
      expect((await runAi(client(answer()), ask, "summary")).ok).toBe(true);
    }
    expect(mocks.saves).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(mocks.reportFailure).not.toHaveBeenCalled();
  });
});

describe("who is charged", () => {
  it("two users at once on one shared SDK client keep their own id", async () => {
    const shared = client(answer());
    setAiClientFactory(() => shared);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const call = (id: string) => {
      setAiUserResolver(async () => ({ id }));
      return withAiClient(async (c) => {
        await gate;
        await runAi(c, ask, id);
        return aiOk(true);
      }, env);
    };
    const a = call("alice");
    await new Promise((r) => setTimeout(r, 10));
    const b = call("bob");
    await new Promise((r) => setTimeout(r, 10));
    release();
    await Promise.all([a, b]);
    await Promise.all(mocks.saves);
    expect(sent.map((s) => [s.body.feature, s.body.user_id]).sort()).toEqual([["alice", "alice"], ["bob", "bob"]]);
    expect(shared.userId).toBeUndefined();
  });

  it("a signed-out or rate-limited request saves nothing", async () => {
    setAiClientFactory(() => client(answer()));
    const route = () => withAiClient(async (c) => aiOk((await runAi(c, ask, "summary")).ok), env);
    setAiUserResolver(async () => null);
    expect((await route()).status).toBe(401);
    setAiRateLimiter(createRateLimiter([{ windowMs: 60_000, max: 1 }]));
    setAiUserResolver(async () => ({ id: "u1" }));
    expect((await route()).status).toBe(200);
    expect((await route()).status).toBe(429);
    await Promise.all(mocks.saves);
    expect(sent).toHaveLength(1);
  });
});

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (name === "__tests__" || name === "node_modules") return [];
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(name) ? [p] : [];
  });

describe("wiring", () => {
  it("every runAi call in the app names its feature", () => {
    const calls = [...files(path.join(ROOT, "app")), ...files(path.join(ROOT, "lib"))]
      .filter((f) => !f.endsWith(path.join("lib", "ai", "client.ts")))
      .flatMap((f) => readFileSync(f, "utf8").split(/\r?\n/).filter((l) => /\brunAi\(/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => ({ f, l })));
    expect(calls.length).toBeGreaterThanOrEqual(17);
    for (const { f, l } of calls) {
      const name = /, "([a-z -]+)"\);/.exec(l)?.[1];
      expect(name, `${f}: ${l}`).toBeDefined();
      const route = /api[\\/]ai[\\/]([a-z-]+)[\\/]route\.ts$/.exec(f)?.[1];
      if (route) expect(name).toBe(route);
    }
  });

  it("no client component pulls the server-only recorder into the browser bundle", () => {
    const resolve = (from: string, spec: string) => {
      const base = spec.startsWith("@/") ? path.join(ROOT, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
      if (!base) return null;
      return [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base].find((p) => existsSync(p) && statSync(p).isFile()) ?? null;
    };
    // Type-only imports are erased from the bundle.
    const imports = (f: string) =>
      [...readFileSync(f, "utf8").matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
        .map((m) => resolve(f, m[1] ?? m[2]))
        .filter((p): p is string => p !== null);
    const roots = ["app", "components", "lib"].flatMap((d) => files(path.join(ROOT, d))).filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
    expect(roots.length).toBeGreaterThan(10);
    const seen = new Set<string>();
    const queue = [...roots];
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      queue.push(...imports(f));
    }
    const bad = [...seen].filter((f) => /lib[\\/](ai[\\/](usage|client)|supabase[\\/]server)\.ts$/.test(f));
    expect(bad).toEqual([]);
  });
});

describe("migration 0016", () => {
  // platform.claude.com/docs/en/about-claude/pricing, read 2026-12-29:
  // input, 5 minute cache write, cache read, output.
  const PUBLISHED: Record<string, number[]> = {
    "claude-sonnet-5-6": [2, 2.5, 0.1, 10],
    "claude-sonnet-5-5": [2, 2.5, 0.1, 10],
    "claude-sonnet-5": [2, 2.5, 0.2, 10],
    "claude-sonnet-4-6": [3, 3.75, 0.3, 15],
    "claude-opus-5-6": [4, 5, 0.2, 20],
    "claude-opus-5-5": [4, 5, 0.2, 20],
    "claude-opus-5": [5, 6.25, 0.5, 25],
    "claude-opus-4-8": [5, 6.25, 0.5, 25],
  };

  it("prices match the published list and include the app's models", () => {
    const rows = [...SQL.matchAll(/\('(claude-[a-z0-9-]+)', ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+)\)/g)];
    expect(Object.fromEntries(rows.map(([, m, ...n]) => [m, n.map(Number)]))).toEqual(PUBLISHED);
    for (const model of [AI_MODEL, FOOD_MODEL]) expect(PUBLISHED[model], model).toBeDefined();
    // 10 dollars per 1,000 searches.
    expect(SQL).toContain("c.web_searches * 0.01");
  });

  it("gives the API roles nothing and has no column that could hold content", () => {
    expect(SQL).not.toMatch(/create policy/i);
    expect(SQL).not.toMatch(/grant [^;]* to (anon|authenticated|public)/i);
    expect(SQL).toContain("enable row level security");
    expect(SQL).toContain("security_invoker = true");
    expect(columns().map((c) => c.name).join()).not.toMatch(/prompt|answer|content|text|request|response|email/);
  });
});
