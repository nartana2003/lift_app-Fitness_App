/** QA for the @anthropic-ai/sdk 1.x upgrade: the real SDK against a stubbed fetch, fake keys only. */
import { propagation } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_MODEL, getAiClient, runAi, type AiRequest } from "../ai/client";
import { FOOD_MODEL } from "../ai/log-food";
import { reportFailure } from "../monitoring/report";

vi.mock("../monitoring/report", () => ({ reportFailure: vi.fn() }));

const KEY = "sk-ant-qa-FAKEKEY123";
const SECRET = "private-workout-note-7781";
const OTHER = "other-credential-999";
const ask: AiRequest = { messages: [{ role: "user", content: SECRET }] };

type Sent = { url: string; headers: Headers; body: string; signal?: AbortSignal | null };
let sent: Sent[];
let logged: string[];

function stub(reply: (n: number, s: Sent) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    const s = { url: String(url), headers: new Headers(init.headers), body: String(init.body), signal: init.signal };
    sent.push(s);
    return reply(sent.length, s);
  });
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const ok = () =>
  json(200, { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "fine" }] });
const err = (status: number, errorCode?: string, headers: Record<string, string> = {}) =>
  json(
    status,
    { type: "error", error: { type: "x", message: `echo ${KEY} ${SECRET}`, details: errorCode ? { error_code: errorCode } : undefined } },
    { "retry-after-ms": "1", ...headers },
  );
const client = (key = KEY) => getAiClient({ ANTHROPIC_API_KEY: key });
const wire = (s: Sent) => `${s.url}\n${[...s.headers].join("\n")}\n${s.body}`;

beforeEach(() => {
  sent = [];
  logged = [];
  vi.mocked(reportFailure).mockClear();
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map((x) => JSON.stringify(x) ?? String(x)).join(" ")));
  }
  vi.stubEnv("ANTHROPIC_BASE_URL", "");
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
  vi.stubEnv("ANTHROPIC_LOG", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  propagation.disable();
});

describe("which credential goes out", () => {
  it("sends only the app key when every other credential variable is set", async () => {
    for (const name of [
      "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_PROFILE", "ANTHROPIC_IDENTITY_TOKEN",
      "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_SERVICE_ACCOUNT_ID",
      "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_SCOPE", "ANTHROPIC_WEBHOOK_SIGNING_KEY",
    ]) vi.stubEnv(name, OTHER);
    stub(ok);
    expect((await runAi(client(), ask)).ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent[0].headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(wire(sent[0])).not.toContain(OTHER);
    expect(logged).toEqual([]);
  });

  it("makes no request when only an auth token or a profile is configured", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", OTHER);
    vi.stubEnv("ANTHROPIC_PROFILE", "default");
    stub(ok);
    for (const env of [{}, { ANTHROPIC_API_KEY: "   " }, { ANTHROPIC_AUTH_TOKEN: OTHER }]) {
      expect(await runAi(getAiClient(env), ask)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(sent).toHaveLength(0);
  });

  it("trims a key pasted with surrounding whitespace", async () => {
    stub(ok);
    await runAi(client(`  ${KEY}\r\n`), ask);
    expect(sent[0].headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("does not leak a key that cannot be an HTTP header value", async () => {
    stub((_, s) => (new Headers(s.headers), ok()));
    const result = await runAi(client(`${KEY}\nbroken`), ask);
    expect(result.ok).toBe(false);
    expect(JSON.stringify([result, logged, vi.mocked(reportFailure).mock.calls])).not.toContain(KEY);
  });
});

describe("tracing stays off", () => {
  it("adds no trace headers even when env turns tracing on and a propagator is registered", async () => {
    vi.stubEnv("ANTHROPIC_OPEN_TELEMETRY", "true");
    vi.stubEnv("ANTHROPIC_OPEN_TELEMETRY_PROPAGATION", "true");
    vi.stubEnv("ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE", "content");
    const inject = vi.fn((_c: unknown, carrier: unknown) => void ((carrier as Record<string, string>).traceparent = "00-leak"));
    propagation.setGlobalPropagator({ inject, extract: (c) => c, fields: () => ["traceparent"] });
    stub(ok);
    await runAi(client(), ask);
    expect(sent[0].headers.get("traceparent")).toBeNull();
    expect(sent[0].headers.get("baggage")).toBeNull();
  });
});

describe("logs and reports", () => {
  it("never writes the key to the console, even with debug logging on", async () => {
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    stub((n) => (n === 1 ? err(500) : ok()));
    await runAi(client(), ask);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toContain(KEY);
  });

  it("is silent at the default level and reports only feature and reason", async () => {
    stub(() => err(500));
    await runAi(client(), ask, "coach");
    expect(logged).toEqual([]);
    expect(vi.mocked(reportFailure).mock.calls).toEqual([["ai", { feature: "coach", reason: "error" }]]);
  });

  it.each([AI_MODEL, FOOD_MODEL])("calls %s with no warning and no local streaming refusal", async (model) => {
    stub(ok);
    expect((await runAi(client(), { ...ask, model })).ok).toBe(true);
    expect(JSON.parse(sent[0].body).model).toBe(model);
    expect(sent[0].headers.get("x-stainless-timeout")).toBe("600");
    expect(logged).toEqual([]);
  });
});

describe("error mapping", () => {
  const codes: [number, string | undefined, string, number][] = [
    [401, undefined, "unavailable", 1],
    [400, undefined, "error", 1],
    [400, "cmek_key_disabled", "error", 1],
    [402, "linked_organization_spend_limit_reached", "error", 1],
    [403, undefined, "error", 1],
    [404, undefined, "error", 1],
    [413, undefined, "error", 1],
    [429, undefined, "rate_limited", 3],
    [429, "enforced_spend_limit_reached", "rate_limited", 3],
    [429, "contract_spend_limit_reached", "rate_limited", 3],
    [429, "ramp_limit_exceeded", "rate_limited", 3],
    [429, "a_code_nobody_knows", "rate_limited", 3],
    [500, undefined, "error", 3],
    [503, "storage_not_ready", "error", 3],
    [529, undefined, "error", 3],
  ];
  it.each(codes)("HTTP %i %s is %s after %i attempts, with no text leaked", async (status, code, reason, attempts) => {
    stub(() => err(status, code));
    const result = await runAi(client(), ask);
    expect(result).toEqual({ ok: false, reason });
    expect(sent).toHaveLength(attempts);
    expect(logged).toEqual([]);
  });

  it("succeeds on the retry and resends the same body and credential", async () => {
    stub((n) => (n === 1 ? err(529) : ok()));
    expect((await runAi(client(), ask)).ok).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toBe(sent[0].body);
    expect(sent[1].headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });
});

describe("timeouts and broken answers", () => {
  it("gives up on a hung server after three 10 minute attempts", async () => {
    vi.useFakeTimers();
    stub((_, s) => new Promise<Response>((_r, reject) => {
      s.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const done = runAi(client(), ask);
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(await done).toEqual({ ok: false, reason: "unavailable" });
    expect(sent).toHaveLength(3);
  });

  it("is unavailable when the connection drops halfway through the answer", async () => {
    stub(() => new Response(
      new ReadableStream({
        start(c) {
          c.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }));
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    expect(await runAi(client(), ask)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("is an error for a 200 that holds invalid JSON", async () => {
    stub(() => new Response("{oops", { status: 200, headers: { "content-type": "application/json" } }));
    expect(await runAi(client(), ask)).toEqual({ ok: false, reason: "error" });
  });

  // runAi() is documented "Never throws"; a proxy or captive portal can answer 200 with no message.
  it("does not throw for a 200 HTML page", async () => {
    stub(() => new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } }));
    await expect(runAi(client(), ask)).resolves.toMatchObject({ ok: false });
  });

  it("does not throw for a 200 with an empty body", async () => {
    stub(() => new Response("", { status: 200, headers: { "content-type": "application/json", "content-length": "0" } }));
    await expect(runAi(client(), ask)).resolves.toMatchObject({ ok: false });
  });
});
