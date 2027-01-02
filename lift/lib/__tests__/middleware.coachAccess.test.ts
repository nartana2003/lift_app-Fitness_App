import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// middleware.ts with Supabase configured (mocked client, no network).
let user: { id: string } | null = null;
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user } }) } }),
}));

const { middleware } = await import("@/middleware");

const hit = (p: string) => middleware(new NextRequest(new URL(p, "http://localhost:3000")));

describe("middleware and the Coach beta check", () => {
  it("answers 401 JSON when signed out, not a login redirect", async () => {
    user = null;
    const res = await hit("/api/coach/access");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("lets a signed-in account through to the route", async () => {
    user = { id: "u1" };
    const res = await hit("/api/coach/access");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("never lets a lookalike path or the Coach page through signed out", async () => {
    user = null;
    for (const p of ["/api/coach/accessx", "/api/coach/access/x", "/api/coach", "/coach"]) {
      const res = await hit(p);
      expect([307, 308]).toContain(res.status);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    }
  });
});
