import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { handleAuthConfirm } from "@/lib/authConfirm";

const req = (qs: string) => new Request(`http://localhost:3000/auth/confirm${qs}`);
const loc = (res: Response) => new URL(res.headers.get("location")!);

describe("handleAuthConfirm", () => {
  it("a good recovery token goes on to /reset-password", async () => {
    const verify = vi.fn(async () => null);
    const res = await handleAuthConfirm(req("?token_hash=abc&type=recovery&next=%2Freset-password"), verify);
    expect(verify).toHaveBeenCalledWith("abc");
    expect(res.status).toBe(303);
    expect(loc(res).origin).toBe("http://localhost:3000");
    expect(loc(res).pathname).toBe("/reset-password");
  });

  it("a rejected token goes to login, remembering the reset page", async () => {
    const res = await handleAuthConfirm(req("?token_hash=abc&type=recovery&next=%2Freset-password"), async () => "verify failed");
    expect(loc(res).pathname).toBe("/login");
    expect(loc(res).searchParams.get("error")).toBe("link");
    expect(loc(res).searchParams.get("next")).toBe("/reset-password");
  });

  it("a thrown error counts as a failed link", async () => {
    const res = await handleAuthConfirm(req("?token_hash=abc&type=recovery"), async () => {
      throw new Error("network");
    });
    expect(loc(res).pathname).toBe("/login");
    expect(loc(res).searchParams.get("error")).toBe("link");
  });

  it("only the recovery type is accepted and Supabase is not called otherwise", async () => {
    const verify = vi.fn(async () => null);
    for (const qs of ["?token_hash=abc&type=signup", "?token_hash=abc&type=magiclink", "?token_hash=abc", "?type=recovery", "?token_hash=&type=recovery"]) {
      expect(loc(await handleAuthConfirm(req(qs), verify)).pathname).toBe("/login");
    }
    expect(verify).not.toHaveBeenCalled();
  });

  it("an oversized token is refused without calling Supabase", async () => {
    const verify = vi.fn(async () => null);
    const res = await handleAuthConfirm(req(`?token_hash=${"a".repeat(513)}&type=recovery`), verify);
    expect(loc(res).pathname).toBe("/login");
    expect(verify).not.toHaveBeenCalled();
  });

  it("never redirects off the site: a hostile next falls back to home", async () => {
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
      const res = await handleAuthConfirm(req(`?token_hash=abc&type=recovery&next=${encodeURIComponent(next)}`), async () => null);
      expect(loc(res).origin).toBe("http://localhost:3000");
      expect(loc(res).pathname).toBe("/");
    }
  });
});

describe("middleware", () => {
  it("/auth/confirm stays public", async () => {
    vi.resetModules();
    vi.doMock("@/lib/supabase/configured", () => ({ supabaseConfigured: true }));
    vi.doMock("@supabase/ssr", () => ({
      createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
    }));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    const { middleware } = await import("@/middleware");
    const res = await middleware(new NextRequest(new URL("/auth/confirm?token_hash=x&type=recovery", "http://localhost:3000")));
    expect(res.headers.get("location")).toBeNull();
  });
});
