import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { summaryPayload } from "../summaryPush";

// public/sw.js run with a fake service worker scope: a summary push from being received to being opened.

const source = readFileSync(path.resolve(__dirname, "../../../public/sw.js"), "utf8");
const ORIGIN = "https://lift.test";
type Handler = (e: Record<string, unknown>) => void;

function worker(o: { windows?: unknown[]; cached?: string[] } = {}) {
  const on: Record<string, Handler> = {};
  const scope = {
    addEventListener: (type: string, h: Handler) => void (on[type] = h),
    location: { origin: ORIGIN },
    registration: { showNotification: vi.fn(async () => {}) },
    clients: { matchAll: async () => o.windows ?? [], openWindow: vi.fn(async () => {}) },
  };
  const cache = {
    match: async (r: string | { url: string }) => (o.cached ?? []).find((c) => c === (typeof r === "string" ? r : r.url.slice(ORIGIN.length))),
  };
  new Function("self", "caches", "fetch", source)(scope, { open: async () => cache }, async () => Promise.reject(new Error("offline")));
  /** Fires an event and waits for what it kept the worker alive for. */
  const fire = async (type: string, e: Record<string, unknown>) => {
    let done: unknown;
    const keep = (p: unknown) => void (done = p);
    on[type]({ waitUntil: keep, respondWith: keep, ...e });
    return done;
  };
  return { scope, fire };
}

const payload = summaryPayload({ kind: "week", date: "2026-12-19" });
const tap = { action: "", notification: { close: () => {}, data: { url: payload.url, kind: payload.kind } } };

describe("summary notification", () => {
  it("shows the text and keeps the link", async () => {
    const { scope, fire } = worker();
    await fire("push", { data: { json: () => payload } });
    expect(scope.registration.showNotification).toHaveBeenCalledWith(
      "Lift",
      expect.objectContaining({ body: "Your weekly summary is ready", tag: payload.tag, data: expect.objectContaining({ url: payload.url }) }),
    );
  });

  it("tapping opens that summary, in the open app or in a new window", async () => {
    const open = { navigate: vi.fn(), focus: vi.fn() };
    await worker({ windows: [open] }).fire("notificationclick", tap);
    expect(open.navigate).toHaveBeenCalledWith("/progress/summary?view=week&date=2026-12-19");
    const closed = worker();
    await closed.fire("notificationclick", tap);
    expect(closed.scope.clients.openWindow).toHaveBeenCalledWith("/progress/summary?view=week&date=2026-12-19");
  });
});

describe("pages while offline", () => {
  const visit = (url: string, cached: string[]) => worker({ cached }).fire("fetch", { request: { method: "GET", mode: "navigate", url: ORIGIN + url } });

  it("a summary for a date that was not opened before gets the saved summary page, not Home", async () => {
    expect(await visit(payload.url, ["/", "/progress/summary"])).toBe("/progress/summary");
    expect(await visit(payload.url, ["/", "/progress/summary", payload.url])).toBe(payload.url);
  });

  it("other pages still fall back to Home", async () => {
    expect(await visit("/workout?routine=1", ["/", "/workout", "/progress/summary"])).toBe("/");
    expect(await visit(payload.url, ["/"])).toBe("/");
  });
});

describe("data files while offline", () => {
  it.each(["/exercises.json", "/foods.json"])("%s comes from the saved copy", async (file) => {
    const request = { method: "GET", mode: "cors", url: ORIGIN + file };
    expect(await worker({ cached: [file] }).fire("fetch", { request })).toBe(file);
  });
});

describe("the food database", () => {
  const get = (url: string) => worker({ cached: ["/foods.json"] }).fire("fetch", { request: { method: "GET", mode: "cors", url: ORIGIN + url, headers: new Headers() } });

  it("comes from the kept copy, unless the app asks for the server's own", async () => {
    expect(await get("/foods.json")).toBe("/foods.json");
    // Not answered here, so the browser fetches it.
    expect(await get("/foods.json?fresh")).toBeUndefined();
  });
});
