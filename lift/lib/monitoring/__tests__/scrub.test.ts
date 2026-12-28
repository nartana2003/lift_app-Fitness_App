import { describe, expect, it } from "vitest";
import { defaultStackParser as nodeParser, type ErrorEvent } from "@sentry/nextjs";
import { defaultStackParser as browserParser } from "@sentry/browser";
import { cleanPath, cleanUrl, FAILURE_MESSAGES, REMOVED, scrubBreadcrumb, scrubEvent } from "../scrub";

const event = (over: Partial<ErrorEvent>): ErrorEvent => ({ type: undefined, event_id: "e1", ...over });
const message = (value: string) => scrubEvent(event({ exception: { values: [{ type: "Error", value }] } })).exception?.values?.[0].value;

describe("cleanPath and cleanUrl", () => {
  it("drops query strings, hashes and ids", () => {
    expect(cleanPath("/save?url=https://tiktok.com/x")).toBe("/save");
    expect(cleanPath("/auth/confirm#access_token=abc")).toBe("/auth/confirm");
    expect(cleanPath("/exercises/Ab_Roller")).toBe("/exercises/:id");
    expect(cleanPath("/exercises/extra-lever-hip-thrust")).toBe("/exercises/:id");
    expect(cleanPath("/history/3f2b9c1e-0000-4000-8000-000000000000")).toBe("/history/:id");
    expect(cleanPath("/api/feedback/12/reply")).toBe("/api/feedback/:id/reply");
  });

  it("keeps fixed pages and route patterns", () => {
    for (const p of ["/", "/progress/summary", "/exercises/new", "/exercises/[id]", "/api/cron/photo-analysis", "/rest/v1/planned_days"]) {
      expect(cleanPath(p)).toBe(p);
    }
  });

  it("keeps the path of Supabase only, never of another site", () => {
    expect(cleanUrl("https://abc.supabase.co/rest/v1/meals?name=eq.chicken")).toBe("https://abc.supabase.co/rest/v1/meals");
    expect(cleanUrl("https://abc.supabase.co/storage/v1/object/photos/uid-1/2026-01-02.jpg")).toBe("https://abc.supabase.co/storage/v1/object/photos/:id/:id");
    expect(cleanUrl("https://www.tiktok.com/someone/video")).toBe("https://www.tiktok.com");
    expect(cleanUrl("/history/w1?x=1")).toBe("/history/:id");
    expect(cleanUrl("data:image/png;base64,AAAA")).toBe(REMOVED);
    expect(cleanUrl("not a url")).toBe(REMOVED);
  });
});

describe("scrubEvent messages", () => {
  it("removes a message that can quote user data", () => {
    for (const m of [
      'Unexpected token c, "chicken 200g" is not valid JSON',
      "Key (email)=(me@example.com) already exists.",
      "bench press 100 kg failed",
      "",
    ]) expect(message(m)).toBe(REMOVED);
  });

  it("keeps the fixed part of known texts and cuts what follows", () => {
    expect(message("Cannot read properties of undefined (reading 'chicken')")).toBe("Cannot read properties of undefined");
    expect(message("Minified React error #418; visit https://react.dev/errors/418?args[]=chicken")).toBe("Minified React error #418");
    expect(message("a.map is not a function")).toBe("a.map is not a function");
    expect(message("query failed")).toBe("query failed");
    expect(message("profiles unavailable")).toBe("profiles unavailable");
  });

  it("keeps only our own fixed event messages", () => {
    expect(scrubEvent(event({ message: FAILURE_MESSAGES.sync })).message).toBe(FAILURE_MESSAGES.sync);
    expect(scrubEvent(event({ message: "chicken" })).message).toBe(REMOVED);
    expect(scrubEvent(event({})).message).toBeUndefined();
  });
});

describe("scrubEvent", () => {
  const dirty = event({
    message: "secret",
    user: { id: "secret", email: "secret@example.com", ip_address: "1.2.3.4" },
    request: { url: "https://app.example/save?secret=1", data: "secret", cookies: { a: "secret" }, headers: { cookie: "secret" }, query_string: "secret" },
    extra: { row: "secret" },
    server_name: "secret",
    logentry: { message: "secret" },
    transaction: "GET /exercises/secret",
    tags: { kind: "sync", table: "meals", code: "23505", failed: 3, other: "secret", reason: "<secret>" },
    contexts: { trace: { trace_id: "t", span_id: "s", data: { x: "secret" } }, account: { x: "secret" }, nextjs: { request_path: "/history/secret?a=secret", router_path: "/history/[id]", route_type: "render" } },
    breadcrumbs: [
      { category: "console", message: "secret", data: { arguments: ["secret"] } },
      { category: "ui.click", message: "button[aria-label=secret]" },
      { category: "fetch", message: "secret", data: { method: "POST", url: "https://abc.supabase.co/rest/v1/meals?n=secret", status_code: 409, body: "secret" } },
    ],
    exception: {
      values: [
        {
          type: "TypeError",
          value: "secret",
          mechanism: { type: "generic", handled: false, data: { a: "secret" } },
          stacktrace: {
            frames: [
              { filename: "https://app.example/_next/static/chunks/0a1B.js?dpl=secret", function: "save", lineno: 1, colno: 2, vars: { row: "secret" }, context_line: "secret", pre_context: ["secret"] },
              { filename: "https://app.example/exercises/secret", lineno: 3 },
              { filename: "/var/task/.next/server/chunks/12.js", lineno: 4 },
            ],
          },
        },
        { type: "a secret name" },
      ],
    },
  });

  it("lets no planted value through, wherever it was put", () => {
    expect(JSON.stringify(scrubEvent(dirty))).not.toMatch(/secret|1\.2\.3\.4/);
  });

  it("keeps what is needed to find the bug", () => {
    const out = scrubEvent(dirty);
    const [first, second] = out.exception!.values!;
    expect(first.type).toBe("TypeError");
    expect(first.mechanism).toEqual({ type: "generic", handled: false });
    expect(first.stacktrace?.frames?.map((f) => f.filename)).toEqual([
      "https://app.example/_next/static/chunks/0a1B.js",
      "/var/task/.next/server/chunks/12.js",
    ]);
    expect(first.stacktrace?.frames?.[0]).toMatchObject({ function: "save", lineno: 1, colno: 2 });
    expect(second.type).toBe("Error");
    expect(out.tags).toEqual({ kind: "sync", table: "meals", code: "23505", failed: 3 });
    expect(out.transaction).toBe("GET /exercises/:id");
    expect(out.contexts?.nextjs).toEqual({ request_path: "/history/:id", router_path: "/history/[id]", route_type: "render" });
    expect(out.breadcrumbs).toHaveLength(1);
  });
});

describe("scrubBreadcrumb", () => {
  it("drops console, clicks and unknown kinds", () => {
    for (const category of ["console", "ui.click", "ui.input", "anything", undefined]) {
      expect(scrubBreadcrumb({ category, message: "chicken" })).toBeNull();
    }
  });

  it("keeps the address, method and status of a request, and page changes", () => {
    expect(scrubBreadcrumb({ category: "xhr", data: { method: "GET", url: "/api/ai/summary?q=chicken", status_code: 503, extra: "x" } })?.data).toEqual({
      method: "GET",
      url: "/api/ai/summary",
      status_code: 503,
    });
    expect(scrubBreadcrumb({ category: "navigation", data: { from: "/", to: "/exercises/Ab_Roller" } })?.data).toEqual({ from: "/", to: "/exercises/:id" });
    expect(scrubBreadcrumb({ category: "http", data: { "http.request.method": "DELETE", url: "/api/ai/summary", status_code: 200 } })?.data?.method).toBe("DELETE");
    expect(scrubBreadcrumb({ category: "fetch" })?.data).toEqual({ method: undefined, url: undefined, status_code: undefined });
  });
});

describe("scrubEvent stack frames, through the SDK's real parsers", () => {
  // V8 (Node, Chrome) puts "Name: message" above the frames; Firefox and Safari give frames only.
  const NODE_FRAMES = [
    "    at Object.loadTargets (/var/task/.next/server/chunks/real_1.js:2:2864)",
    "    at async handler (/var/task/node_modules/next/dist/server/base-server.js:1778:9)",
    "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
  ];
  const CHROME_FRAMES = ["    at save (https://app.example/_next/static/chunks/0real.js:1:20)", "    at https://app.example/_next/static/chunks/1real.js:3:4"];
  const FIREFOX_FRAMES = ["save@https://app.example/_next/static/chunks/0real.js:1:20", "@https://app.example/_next/static/chunks/1real.js:3:4"];

  const HOSTILE = [
    'note "lunch\nat zzsecret with friends',
    "x\nat zzsecret:1:1",
    "x\n    at zzsecret (zzsecret:1:1)",
    "x\n    at eat zzsecret today (/home/zzsecret.js:1:1)",
    "x\n    at zzsecret (/var/task/.next/server/chunks/zzsecret.js:1:1)",
    "x\n    at zzsecret (/var/task/node_modules/fake/ordinary.js:1:1)",
    "x\n    at zzsecret (/var/task/.next/server/%6frdinary.js:1:1)",
    "x\n    at zzsecret (https://app.example/_next/static/chunks/fake.js:1:1)",
    "x\nzzsecret@https://app.example/_next/static/chunks/fake.js:1:1",
    "x\nzzsecret@https://zzsecret.example/page:1:1",
    "x\n/zzsecret/lunch.js:1:1",
    "x\r\nat zzsecret (node:zzsecret:1:1)",
    "x\n    at a (data:zzsecret,1:1)",
  ];

  const scrubbed = (parser: typeof nodeParser, value: string, stack: string, skip = 0) =>
    scrubEvent(event({ exception: { values: [{ type: "Error", value, stacktrace: { frames: parser(stack, skip) } }] } }));
  const files = (e: ErrorEvent) => e.exception!.values![0].stacktrace!.frames!.map((f) => f.filename);

  it.each(HOSTILE)("server: no text of %j gets out, and the real frames stay", (message) => {
    const out = scrubbed(nodeParser, message, `Error: ${message}\n${NODE_FRAMES.join("\n")}`, 1);
    expect(JSON.stringify(out)).not.toMatch(/zzsecret|lunch|friends|today/);
    expect(files(out)).toEqual(["node:internal/process/task_queues", "/var/task/node_modules/next/dist/server/base-server.js", "/var/task/.next/server/chunks/real_1.js"]);
  });

  it.each(HOSTILE)("browser: no text of %j gets out, and the real frames stay", (message) => {
    for (const stack of [`Error: ${message}\n${CHROME_FRAMES.join("\n")}`, `Error: ${message}\n${FIREFOX_FRAMES.join("\n")}`, FIREFOX_FRAMES.join("\n")]) {
      const out = scrubbed(browserParser, message, stack);
      expect(JSON.stringify(out)).not.toMatch(/zzsecret|lunch|friends|today/);
      expect(files(out)).toEqual(["https://app.example/_next/static/chunks/1real.js", "https://app.example/_next/static/chunks/0real.js"]);
    }
  });

  it("cuts a folder with odd characters, drops the module and hides an odd function name", () => {
    const [frame] = scrubEvent(
      event({ exception: { values: [{ value: "", stacktrace: { frames: [{ filename: "C:\\My Files\\lift\\node_modules\\next\\a.js", module: "My Files", function: "my long text", lineno: 1 }] } }] } }),
    ).exception!.values![0].stacktrace!.frames!;
    expect(frame).toEqual({ filename: "node_modules\\next\\a.js", function: "?", lineno: 1, colno: undefined, in_app: undefined });
  });
});
