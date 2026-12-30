import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anonClient, createUser, deleteUser, type TestUser } from "./local";

// The Coach beta list against real Supabase sessions. Only the cookie lookup is
// replaced: getUser() and the confirmed email come from the local stack.
let session: SupabaseClient;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => session }));

import { GET } from "@/app/api/coach/access/route";
import { guardAiRequest } from "@/lib/ai/guard";
import { coachAllowed } from "@/lib/coachAccess";

let tester: TestUser;
let other: TestUser;

beforeAll(async () => {
  tester = await createUser();
  other = await createUser();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteUser(tester);
  await deleteUser(other);
});

beforeEach(async () => {
  const { data } = await tester.client.auth.getUser();
  // Only switches the account checks on; the session above does the talking.
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "local");
  vi.stubEnv("COACH_BETA_EMAILS", data.user!.email!.toUpperCase());
});

describe("Coach beta list with real sessions", () => {
  it("lets the listed account in", async () => {
    session = tester.client;
    expect(await (await GET()).json()).toEqual({ allowed: true });
    expect(await guardAiRequest(process.env, coachAllowed)).toBeNull();
  });

  it("refuses another signed-in account, which keeps the other AI routes", async () => {
    session = other.client;
    expect(await (await GET()).json()).toEqual({ allowed: false });
    expect((await guardAiRequest(process.env, coachAllowed))?.status).toBe(403);
    expect(await guardAiRequest(process.env)).toBeNull();
  });

  it("answers 401 with no session", async () => {
    session = anonClient();
    expect((await GET()).status).toBe(401);
    expect((await guardAiRequest(process.env, coachAllowed))?.status).toBe(401);
  });
});
