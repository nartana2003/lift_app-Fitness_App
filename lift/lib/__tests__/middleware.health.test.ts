import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// middleware.ts with Supabase configured, nobody signed in (mocked client, no network).
const getUser = vi.fn(async () => ({ data: { user: null } }));
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser } }) }));

const { middleware } = await import("@/middleware");
const { GET } = await import("@/app/api/health/route");
const hit = (p: string) => middleware(new NextRequest(new URL(p, "http://localhost:3000")));

describe("/api/health", () => {
  it("is public and does not ask Supabase", async () => {
    const res = await hit("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("opens no other path", async () => {
    for (const p of ["/api/healthx", "/api/health/x", "/api/health/", "/api", "/health", "/API/HEALTH"]) {
      const res = await hit(p);
      expect(new URL(res.headers.get("location")!).pathname, p).toMatch(/^\/login\/?$/);
    }
  });

  it("answers a small fixed body", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
  });
});
