// QA: tries to get past the Coach beta gate on the server.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAiClientFactory, type AiClient } from "@/lib/ai/client";
import { createRateLimiter, setAiRateLimiter, setAiUserResolver } from "@/lib/ai/guard";
import { coachAllowed, coachBetaEmails } from "@/lib/coachAccess";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => ({ auth: { getUser } }) }));

import { GET } from "@/app/api/coach/access/route";

const SUPA = { NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" };
const LIST = "tester@example.com";
const COACH = ["suggest-split", "review-setup", "generate-routines", "evidence-picks", "optimise-split"];
const CONFIRMED = "2026-01-01T00:00:00Z";
const createMessage = vi.fn();

const session = (user: Record<string, unknown> | null, error: unknown = null) => getUser.mockResolvedValue({ data: { user }, error });
const confirmed = (email: string, id = "u1") => session({ id, email, email_confirmed_at: CONFIRMED });

async function post(name: string, init: RequestInit = {}, query = "") {
  const mod = (await import(`@/app/api/ai/${name}/route`)) as { POST: (r: Request) => Promise<Response> };
  const req = new Request(`http://localhost/api/ai/${name}${query}`, { method: "POST", body: "not json", ...init });
  return { req, res: await mod.POST(req) };
}

beforeEach(() => {
  getUser.mockReset();
  createMessage.mockReset();
  for (const [k, v] of Object.entries(SUPA)) vi.stubEnv(k, v);
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  vi.stubEnv("COACH_BETA_EMAILS", LIST);
  setAiClientFactory(() => ({ createMessage }) as unknown as AiClient);
});

afterEach(() => {
  setAiUserResolver(null);
  setAiRateLimiter(null);
  setAiClientFactory(null);
  vi.unstubAllEnvs();
});

describe("list parsing", () => {
  it("copes with pasted whitespace, line ends, repeats and empty entries", () => {
    expect(coachBetaEmails({ COACH_BETA_EMAILS: "\ttester@example.com\r\n,,\n second@example.com \n" })).toEqual(["tester@example.com", "second@example.com"]);
    expect(coachAllowed({ id: "u", email: "tester@example.com" }, { ...SUPA, COACH_BETA_EMAILS: "tester@example.com,tester@example.com\n" })).toBe(true);
  });

  it.each([
    "tester@example.com;second@example.com",
    "tester@example.com second@example.com",
    "tester@example.com\nsecond@example.com",
    '"tester@example.com"',
    "Tester <tester@example.com>",
    "*",
    "*@example.com",
    "@example.com",
    "example.com",
    "true",
  ])("a wrongly written list fails closed: %j", (COACH_BETA_EMAILS) => {
    expect(coachAllowed({ id: "u", email: "tester@example.com" }, { ...SUPA, COACH_BETA_EMAILS })).toBe(false);
  });

  it("lookalike addresses are different accounts", () => {
    const env = { ...SUPA, COACH_BETA_EMAILS: LIST };
    for (const email of ["tester+x@example.com", "tes.ter@example.com", "tester@example.com.evil.test", "tester@sub.example.com", "tester@example.com,x@example.com", "test\u0435r@example.com"]) {
      expect(coachAllowed({ id: "u", email }, env), email).toBe(false);
    }
  });

  it("a NEXT_PUBLIC list is not honoured", () => {
    expect(coachAllowed({ id: "u", email: LIST }, { ...SUPA, NEXT_PUBLIC_COACH_BETA_EMAILS: LIST })).toBe(false);
  });
});

describe.each(COACH)("%s with the real session lookup", (name) => {
  it("lets the confirmed listed account through, any case", async () => {
    confirmed("Tester@Example.COM");
    expect((await post(name)).res.status).toBe(400);
  });

  it.each([
    ["no confirmation date", { id: "u1", email: LIST }],
    ["a null confirmation date", { id: "u1", email: LIST, email_confirmed_at: null }],
    ["an empty confirmation date", { id: "u1", email: LIST, email_confirmed_at: "" }],
    ["only a confirmed phone", { id: "u1", email: "", phone_confirmed_at: CONFIRMED, confirmed_at: CONFIRMED }],
    ["the listed address only pending as a change", { id: "u1", email: "other@example.com", email_confirmed_at: CONFIRMED, new_email: LIST }],
    ["the listed address only in metadata and identities", { id: "u1", email: "other@example.com", email_confirmed_at: CONFIRMED, user_metadata: { email: LIST }, identities: [{ identity_data: { email: LIST } }] }],
  ])("403 with %s", async (_label, user) => {
    session(user);
    const { req, res } = await post(name);
    expect(res.status).toBe(403);
    expect(req.bodyUsed).toBe(false);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("403 when the client names the tester in headers, query, cookie or body", async () => {
    confirmed("other@example.com", "u2");
    const { res } = await post(
      name,
      {
        headers: { authorization: `Bearer ${LIST}`, "x-user-email": LIST, "x-email": LIST, "x-coach-beta": "true", cookie: `email=${LIST}; lift-coach-access=true` },
        body: JSON.stringify({ email: LIST, user: { email: LIST }, allowed: true }),
      },
      `?email=${LIST}&allowed=true`,
    );
    expect(res.status).toBe(403);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("401 when Supabase reports an error even with a listed user", async () => {
    session({ id: "u1", email: LIST, email_confirmed_at: CONFIRMED }, new Error("expired"));
    expect((await post(name)).res.status).toBe(401);
  });
});

describe("rate limit and the beta", () => {
  it("refused calls cost nothing, and removal from the list answers 403 rather than 429", async () => {
    setAiRateLimiter(createRateLimiter([{ windowMs: 60_000, max: 2 }]));
    vi.stubEnv("COACH_BETA_EMAILS", "");
    confirmed(LIST);
    for (let i = 0; i < 20; i++) expect((await post(COACH[i % COACH.length])).res.status).toBe(403);
    vi.stubEnv("COACH_BETA_EMAILS", LIST);
    expect((await post("optimise-split")).res.status).toBe(400);
    expect((await post("suggest-split")).res.status).toBe(400);
    expect((await post("review-setup")).res.status).toBe(429);
    vi.stubEnv("COACH_BETA_EMAILS", "");
    expect((await post("review-setup")).res.status).toBe(403);
  });

  it("an outsider refused by the Coach keeps the whole budget for the other AI routes", async () => {
    setAiRateLimiter(createRateLimiter([{ windowMs: 60_000, max: 1 }]));
    confirmed("other@example.com", "u2");
    for (const name of COACH) await post(name);
    expect((await post("parse-log")).res.status).toBe(400);
    expect((await post("parse-log")).res.status).toBe(429);
  });
});

describe("GET /api/coach/access with the real session lookup", () => {
  it("says no to an unconfirmed listed email and leaks no list", async () => {
    session({ id: "u1", email: LIST });
    expect(await (await GET()).json()).toEqual({ allowed: false });
    confirmed("other@example.com");
    const res = await GET();
    expect(await res.text()).toBe('{"allowed":false}');
  });

  it("a missing AI key does not change who is allowed", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    confirmed(LIST);
    expect(await (await GET()).json()).toEqual({ allowed: true });
  });

  it("placeholder Supabase env counts as local-only for the route and the gate alike", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://YOUR-PROJECT.supabase.co");
    expect(await (await GET()).json()).toEqual({ allowed: true });
    expect((await post("optimise-split")).res.status).toBe(400);
    expect(getUser).not.toHaveBeenCalled();
  });
});

describe("source", () => {
  const root = path.resolve(__dirname, "../..");
  const files = (dir: string): string[] =>
    readdirSync(path.join(root, dir)).flatMap((n) => {
      const rel = `${dir}/${n}`;
      if (n === "__tests__" || n.includes(".test.")) return [];
      return statSync(path.join(root, rel)).isDirectory() ? files(rel) : /\.(ts|tsx|js)$/.test(n) ? [rel] : [];
    });
  const all = [...files("app"), ...files("components"), ...files("lib")];
  const read = (f: string) => readFileSync(path.join(root, f), "utf8");

  it("exactly the five Coach routes use the beta gate", () => {
    const gated = all.filter((f) => f.startsWith("app/api/ai/") && /withCoachAiClient/.test(read(f))).map((f) => f.split("/")[3]);
    expect(gated.sort()).toEqual([...COACH].sort());
  });

  it("no browser code reads the list or imports the server gate", () => {
    expect(all.filter((f) => /NEXT_PUBLIC_COACH/.test(read(f)))).toEqual([]);
    const client = all.filter((f) => /^["']use client["']/m.test(read(f)));
    expect(client.filter((f) => /coachAccess["']|COACH_BETA_EMAILS/.test(read(f)) && /from ["'][^"']*\/coachAccess["']|env\.COACH/.test(read(f)))).toEqual([]);
  });

  it("only Coach-page components call a gated route, so no open screen now meets a 403", () => {
    const callers = all.filter((f) => !f.startsWith("app/api/") && new RegExp(`/api/ai/(${COACH.join("|")})["'\`]`).test(read(f).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")));
    expect(callers.sort()).toEqual(["components/coach/OptimiseSplit.tsx", "components/goals/CoachSetup.tsx", "components/goals/EvidencePicks.tsx", "components/routines/GeneratePlan.tsx"]);
    // GeneratePlan.tsx only lends helpers to CoachSetup: its own button is not on any screen.
    expect(all.filter((f) => /<GeneratePlan[\s/>]/.test(read(f)))).toEqual([]);
  });
});
