/** QA: with a blank DSN nothing starts, nothing is sent and no behaviour changes. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { NextRequest } from "next/server";
import { reportCrash, reportFailure } from "../monitoring/report";
import { flushReports, monitorReminders } from "../monitoring/server";
import { handleCronJob } from "../cron/job";

const SECRET = "s".repeat(32);
const env = { CRON_SECRET: SECRET, NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service" };
const req = () => new Request("http://localhost/api/cron/x", { headers: { authorization: `Bearer ${SECRET}` } });

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "   ");
  await import("../../sentry.server.config");
  await import("../../instrumentation-client");
});
afterAll(() => vi.unstubAllEnvs());

describe("monitoring off", () => {
  it("starts no client and every helper is a quiet no-op", async () => {
    expect(Sentry.getClient()).toBeUndefined();
    const net = vi.spyOn(globalThis, "fetch");
    expect(() => reportFailure("ai", { feature: "x" }, new Error("y"))).not.toThrow();
    expect(() => reportCrash(new Error("y"))).not.toThrow();
    expect(() => reportCrash(null)).not.toThrow();
    await expect(monitorReminders(async () => 7)).resolves.toBe(7);
    await expect(flushReports()).resolves.toBeUndefined();
    expect(net).not.toHaveBeenCalled();
    net.mockRestore();
  });

  it("cron answers are unchanged, including odd job results", async () => {
    for (const result of [{ failed: 0 }, { failed: 3 }, null, 5]) {
      const res = await handleCronJob(req(), { job: "t", env, run: async () => result });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(result);
    }
  });
});

describe("/api/health does not widen access", () => {
  it("leaves traversal, encoded and look-alike paths protected", async () => {
    vi.resetModules();
    vi.doMock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
    vi.doMock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
    const { middleware } = await import("@/middleware");
    const hit = (p: string) => middleware(new NextRequest(`http://localhost:3000${p}`));
    expect((await hit("/api/health/../ai/summary")).status).toBe(401);
    expect((await hit("/api/health/%2e%2e/push/subscribe")).status).toBe(401);
    expect((await hit("/api/feedback?x=/api/health")).status).toBe(401);
    for (const p of ["/api/health%2F..%2Fx", "/profile?/api/health", "/api//health", "/api/health;x"]) {
      expect((await hit(p)).headers.get("location"), p).toContain("/login");
    }
    vi.doUnmock("@/lib/supabase/configured");
    vi.doUnmock("@supabase/ssr");
  });
});
