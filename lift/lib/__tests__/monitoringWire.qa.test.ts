/**
 * QA: the real Sentry SDK, started by sentry.server.config.ts, posting to a
 * local server. Everything that would reach Sentry is searched for secrets.
 */
import http from "node:http";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { reportFailure } from "../monitoring/report";
import { flushReports, monitorReminders } from "../monitoring/server";

const SECRET = "zzsecretzz";
const bodies: string[] = [];
const seenByApp: http.IncomingHttpHeaders[] = [];
let ingest: http.Server;
let app: http.Server;
let appUrl = "";

const listen = (s: http.Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port)));
const wire = () => bodies.join("\n");

beforeAll(async () => {
  ingest = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      bodies.push((req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(raw) : raw).toString("utf8"));
      res.end("{}");
    });
  });
  const port = await listen(ingest);
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", `  http://publickey@127.0.0.1:${port}/1  `);
  await import("../../sentry.server.config");
  app = http.createServer((req, res) => {
    seenByApp.push(req.headers);
    if (req.url?.startsWith("/boom")) Sentry.captureException(new Error(`Key (email)=(${SECRET}@x.com) exists`));
    res.end("ok");
  });
  appUrl = `http://127.0.0.1:${await listen(app)}`;
});

afterAll(async () => {
  await Sentry.close(1000);
  ingest.close();
  app.close();
  vi.unstubAllEnvs();
});

describe("what leaves the server", () => {
  it("does not install the parts that collect contents", () => {
    const names = Sentry.getClient()!.getOptions().integrations.map((i) => i.name);
    for (const off of ["Console", "LocalVariables", "LocalVariablesAsync", "RequestData", "ProcessSession", "Modules"]) {
      expect(names).not.toContain(off);
    }
    expect(names.filter((n) => /session|replay|tracing|console|localvar/i.test(n))).toEqual([]);
  });

  it("leaks nothing from scope, breadcrumbs, causes, thrown objects or requests", async () => {
    Sentry.setUser({ id: SECRET, email: `${SECRET}@x.com`, ip_address: "1.2.3.4" });
    Sentry.setExtra("food", SECRET);
    Sentry.setContext("body", { weight: SECRET });
    Sentry.setTag("note", SECRET);
    Sentry.addBreadcrumb({ category: "console", message: SECRET });
    Sentry.addBreadcrumb({ category: "ui.click", message: SECRET });
    console.log(SECRET);
    console.error(SECRET);

    // An outgoing request with a secret in its query, id, header and body.
    await fetch(`${appUrl}/rest/v1/workouts/${SECRET}?email=eq.${SECRET}`, { method: "POST", body: SECRET, headers: { authorization: `Bearer ${SECRET}` } });
    // The app must receive no tracing headers from monitoring.
    expect(seenByApp.at(-1)).not.toHaveProperty("sentry-trace");
    expect(seenByApp.at(-1)).not.toHaveProperty("baggage");

    // An incoming request with cookies, during which an error is captured.
    await new Promise<void>((ok) =>
      http.get(`${appUrl}/boom?token=${SECRET}`, { headers: { cookie: `sb=${SECRET}`, referer: `http://x/?q=${SECRET}` } }, (r) => r.resume().on("end", ok)),
    );

    Sentry.captureException(new Error(SECRET, { cause: new Error(`cause ${SECRET}`) }));
    Sentry.captureException({ meal: SECRET, [SECRET]: 1 });
    Sentry.captureException(SECRET);
    Sentry.captureException(new AggregateError([new Error(SECRET)], SECRET));
    Sentry.captureMessage(`user typed ${SECRET}`);
    const named = new Error("x");
    named.name = `${SECRET}@x.com`;
    Sentry.captureException(named);

    Sentry.captureRequestError(
      new TypeError(SECRET),
      { path: `/exercises/${SECRET}?name=${SECRET}`, method: "POST", headers: { cookie: SECRET, authorization: SECRET } },
      { routerKind: "App Router", routePath: "/exercises/[id]", routeType: "render" },
    );
    await Sentry.flush(3000);

    expect(bodies.length).toBeGreaterThan(5);
    expect(wire()).toContain('"exception"');
    expect(wire()).toContain("/exercises/:id");
    expect(wire()).not.toContain(SECRET);
    expect(wire()).not.toContain("1.2.3.4");
    expect(wire()).not.toMatch(/"server_name"/);
  });

  it("sends a failure report and a check-in without personal data", async () => {
    bodies.length = 0;
    reportFailure("push", { job: "reminders", failed: 2 });
    await expect(monitorReminders(async () => ({ sent: 1 }))).resolves.toEqual({ sent: 1 });
    const failure = new Error(SECRET);
    await expect(monitorReminders(async () => Promise.reject(failure))).rejects.toBe(failure);
    await flushReports();
    expect(wire()).toContain("Reminder pushes failed");
    expect(wire()).toContain('"status":"ok"');
    expect(wire()).toContain('"status":"error"');
    expect(wire()).not.toContain(SECRET);
  });

  // The comment in scrub.ts promises breadcrumbs keep address, method and status.
  it("keeps the method of a server request breadcrumb", async () => {
    bodies.length = 0;
    await fetch(`${appUrl}/rest/v1/workouts`, { method: "DELETE" });
    Sentry.captureException(new Error("fetch failed"));
    await Sentry.flush(3000);
    const event = wire()
      .split("\n")
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .find((o) => o?.exception);
    const crumb = event.breadcrumbs.findLast((b: { category: string }) => b.category === "http");
    expect(crumb.data.status_code).toBe(200);
    expect(crumb.data.method).toBe("DELETE");
  });

  it("does not take stack frames out of a multi-line error message", async () => {
    bodies.length = 0;
    Sentry.captureException(new Error(`Could not save note "lunch\nat ${SECRET} with friends"`));
    await Sentry.flush(3000);
    expect(wire()).not.toContain(SECRET);
  });
});
