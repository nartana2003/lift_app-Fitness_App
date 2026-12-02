import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { handleAuthCallback } from "@/lib/authCallback";

// middleware.ts with Supabase configured and nobody signed in (mocked client, no network).
vi.mock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");

const { middleware } = await import("@/middleware");
const hit = (p: string) => middleware(new NextRequest(new URL(p, "http://localhost:3000")));

describe("reset password routes", () => {
  it("/reset-password needs a session: signed out goes to login with next", async () => {
    const loc = new URL((await hit("/reset-password")).headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("next")).toBe("/reset-password");
  });

  it("/login and /auth/callback stay public", async () => {
    expect((await hit("/login")).headers.get("location")).toBeNull();
    expect((await hit("/auth/callback?code=x&next=%2Freset-password")).headers.get("location")).toBeNull();
  });

  it("a good code sends the user on to /reset-password", async () => {
    const res = await handleAuthCallback(
      new Request("http://localhost:3000/auth/callback?code=abc&next=%2Freset-password"),
      async () => null,
    );
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/reset-password");
  });

  it("an expired or used link goes back to login, remembering the reset page", async () => {
    const res = await handleAuthCallback(
      new Request("http://localhost:3000/auth/callback?code=abc&next=%2Freset-password"),
      async () => "exchange failed",
    );
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("error")).toBe("link");
    expect(loc.searchParams.get("next")).toBe("/reset-password");
  });
});
