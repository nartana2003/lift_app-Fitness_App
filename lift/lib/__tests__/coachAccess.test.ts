import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAiClientFactory, type AiClient } from "@/lib/ai/client";
import { setAiRateLimiter, setAiUserResolver, supabaseUserResolver, type AiUser } from "@/lib/ai/guard";
import { coachAllowed, coachBetaEmails } from "@/lib/coachAccess";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => ({ auth: { getUser } }) }));

import { GET } from "@/app/api/coach/access/route";

const SUPA = { NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" };
const LIST = "tester@example.com";
const TESTER: AiUser = { id: "u1", email: "tester@example.com" };
const OTHER: AiUser = { id: "u2", email: "other@example.com" };

const COACH_ROUTES = ["suggest-split", "review-setup", "generate-routines", "evidence-picks", "optimise-split"];
const OTHER_ROUTES = [
  "classify-exercise", "goal-gaps", "log-food", "parse-log", "photo-analysis", "plateau-fix", "social-import", "summary", "swap-exercise",
];

function configure(list: string | undefined) {
  for (const [k, v] of Object.entries(SUPA)) vi.stubEnv(k, v);
  vi.stubEnv("COACH_BETA_EMAILS", list);
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
}

beforeEach(() => getUser.mockReset());

afterEach(() => {
  setAiUserResolver(null);
  setAiRateLimiter(null);
  setAiClientFactory(null);
  vi.unstubAllEnvs();
});

describe("coachBetaEmails", () => {
  it("splits on commas, trims, lowercases and drops blanks", () => {
    expect(coachBetaEmails({ COACH_BETA_EMAILS: " Tester@Example.com , ,second@example.com," })).toEqual(["tester@example.com", "second@example.com"]);
    expect(coachBetaEmails({ COACH_BETA_EMAILS: " , " })).toEqual([]);
    expect(coachBetaEmails({})).toEqual([]);
  });
});

describe("coachAllowed", () => {
  it("allows everyone in local-only mode", () => {
    expect(coachAllowed(null, {})).toBe(true);
  });

  it("allows nobody when Supabase is configured and the list is missing or blank", () => {
    for (const COACH_BETA_EMAILS of [undefined, "", "  ", ","]) expect(coachAllowed(TESTER, { ...SUPA, COACH_BETA_EMAILS })).toBe(false);
  });

  it("matches the whole email in any case", () => {
    const env = { ...SUPA, COACH_BETA_EMAILS: "Tester@example.com, second@example.com" };
    expect(coachAllowed(TESTER, env)).toBe(true);
    expect(coachAllowed({ id: "u1", email: "TESTER@Example.com" }, env)).toBe(true);
    expect(coachAllowed(OTHER, env)).toBe(false);
    for (const email of ["tester@example.co", "xtester@example.com", "tester", "", undefined]) expect(coachAllowed({ id: "u3", email }, env)).toBe(false);
    expect(coachAllowed(null, env)).toBe(false);
  });
});

describe("the session email", () => {
  it("is used only when Supabase confirmed it, and never read from user_metadata", async () => {
    getUser.mockResolvedValue({ data: { user: { ...TESTER, email_confirmed_at: "2026-01-01T00:00:00Z" } }, error: null });
    expect(await supabaseUserResolver()).toEqual(TESTER);
    getUser.mockResolvedValue({ data: { user: { ...TESTER, user_metadata: { email_verified: true } } }, error: null });
    expect(await supabaseUserResolver()).toEqual({ id: "u1" });
    getUser.mockResolvedValue({ data: { user: { id: "u2", user_metadata: { email: LIST } } }, error: null });
    expect(await supabaseUserResolver()).toEqual({ id: "u2" });
  });
});

describe("AI routes", () => {
  const createMessage = vi.fn();
  /** Posts a body that is not JSON: 400 means the request got past every check. */
  async function post(name: string, headers: Record<string, string> = {}) {
    const mod = (await import(`@/app/api/ai/${name}/route`)) as { POST: (r: Request) => Promise<Response> };
    const req = new Request(`http://localhost/api/ai/${name}`, { method: "POST", body: "not json", headers });
    return { req, res: await mod.POST(req) };
  }

  beforeEach(() => {
    createMessage.mockReset();
    setAiClientFactory(() => ({ createMessage }) as unknown as AiClient);
  });

  it.each(COACH_ROUTES)("%s: a listed account gets through with one session lookup", async (name) => {
    configure(LIST);
    const resolver = vi.fn(async () => TESTER);
    setAiUserResolver(resolver);
    expect((await post(name)).res.status).toBe(400);
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it.each(COACH_ROUTES)("%s: other accounts get 403 before the body is read, with no model call and no use of the rate limit", async (name) => {
    const check = vi.fn(() => ({ ok: true as const }));
    setAiRateLimiter({ check, reset() {} });
    for (const [list, user] of [[LIST, OTHER], [LIST, { id: "u3" }], [undefined, TESTER], ["", TESTER]] as [string | undefined, AiUser][]) {
      configure(list);
      setAiUserResolver(async () => user);
      const { req, res } = await post(name, { "x-user-email": LIST });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
      expect(req.bodyUsed).toBe(false);
    }
    expect(createMessage).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it.each(COACH_ROUTES)("%s: 401 signed out or when the lookup fails, 503 with no key, open in local-only mode", async (name) => {
    configure(LIST);
    setAiUserResolver(async () => null);
    expect((await post(name)).res.status).toBe(401);
    setAiUserResolver(async () => Promise.reject(new Error("down")));
    expect((await post(name)).res.status).toBe(401);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect((await post(name)).res.status).toBe(400);
    configure(LIST);
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    setAiUserResolver(async () => OTHER);
    expect((await post(name)).res.status).toBe(503);
  });

  it.each(OTHER_ROUTES)("%s: not part of the beta, so an unlisted account still gets through", async (name) => {
    configure(undefined);
    setAiUserResolver(async () => OTHER);
    expect((await post(name)).res.status).toBe(400);
  });
});

describe("GET /api/coach/access", () => {
  const ask = async (list: string | undefined, user: AiUser | null) => {
    configure(list);
    setAiUserResolver(async () => user);
    const res = await GET();
    return { status: res.status, body: await res.json(), cache: res.headers.get("Cache-Control") };
  };

  it("says who may use the beta, never cached", async () => {
    expect(await ask(LIST, TESTER)).toEqual({ status: 200, body: { allowed: true }, cache: "no-store" });
    expect(await ask(LIST, OTHER)).toEqual({ status: 200, body: { allowed: false }, cache: "no-store" });
    expect(await ask(undefined, TESTER)).toEqual({ status: 200, body: { allowed: false }, cache: "no-store" });
  });

  it("answers 401 JSON when signed out or when the lookup fails", async () => {
    expect(await ask(LIST, null)).toMatchObject({ status: 401, body: { error: "unauthorized" } });
    setAiUserResolver(async () => Promise.reject(new Error("down")));
    expect((await GET()).status).toBe(401);
  });

  it("allows local-only mode without a session lookup", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const resolver = vi.fn(async () => null);
    setAiUserResolver(resolver);
    expect(await (await GET()).json()).toEqual({ allowed: true });
    expect(resolver).not.toHaveBeenCalled();
  });
});
