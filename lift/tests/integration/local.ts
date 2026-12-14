import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** URL and keys of the running local Supabase. Never reads .env, so a hosted project cannot be used. */
function localStack() {
  const out = execSync("npx supabase status -o env", { encoding: "utf8" });
  const get = (name: string) => {
    const value = new RegExp(`^${name}="?([^"\\r\\n]+)"?`, "m").exec(out)?.[1];
    if (!value) throw new Error(`supabase status did not report ${name}. Is it running? (npx supabase start)`);
    return value;
  };
  const url = get("API_URL");
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
    throw new Error("Integration tests only run against a local Supabase");
  }
  return { url, anonKey: get("ANON_KEY"), serviceKey: get("SERVICE_ROLE_KEY") };
}

const stack = localStack();
const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** Bypasses row-level security: for setting up and checking data only. */
export const admin = createClient(stack.url, stack.serviceKey, options);

export const anonClient = () => createClient(stack.url, stack.anonKey, options);

export type TestUser = { id: string; client: SupabaseClient };

/** A new confirmed account with its own signed-in client. */
export async function createUser(): Promise<TestUser> {
  const email = `it-${randomUUID()}@example.test`;
  const password = randomUUID();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const client = anonClient();
  const signedIn = await client.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  return { id: created.data.user.id, client };
}

/** Deleting the account cascades to its rows. */
export async function deleteUser(user: TestUser | undefined) {
  if (user) await admin.auth.admin.deleteUser(user.id);
}
