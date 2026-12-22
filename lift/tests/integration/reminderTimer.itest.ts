import { execSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabaseReminderStore } from "@/lib/push/reminderJob";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// reminder_sends and the timer (migration 0011): each reminder is claimed once,
// only the server can see the table, and the timer sends the right request.
const store = supabaseReminderStore(admin);
const DUE = "2026-10-26T18:00:00.000Z";
const NEXT = "2026-10-28T18:00:00.000Z";
let alice: TestUser;
let bob: TestUser;

const rows = async (user: TestUser) => {
  const { data, error } = await admin.from("reminder_sends").select("due_at").eq("user_id", user.id).order("due_at");
  if (error) throw error;
  return data.map((r) => new Date(r.due_at).toISOString());
};

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
});

afterAll(async () => {
  await deleteUser(alice);
  await deleteUser(bob);
});

describe("supabaseReminderStore claims", () => {
  it("claims a reminder once, per user and per time", async () => {
    expect(await store.claim(alice.id, DUE)).toBe(true);
    expect(await store.claim(alice.id, DUE)).toBe(false);
    expect(await store.claim(alice.id, NEXT)).toBe(true);
    expect(await store.claim(bob.id, DUE)).toBe(true);
    expect(await rows(alice)).toEqual([DUE, NEXT]);
  });

  it("only one of several overlapping runs gets the claim", async () => {
    const at = "2026-10-30T18:00:00.000Z";
    const got = await Promise.all([1, 2, 3, 4].map(() => store.claim(alice.id, at)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it("a released reminder can be claimed again; others stay claimed", async () => {
    await store.release(alice.id, DUE);
    expect(await store.claim(alice.id, NEXT)).toBe(false);
    expect(await store.claim(bob.id, DUE)).toBe(false);
    expect(await store.claim(alice.id, DUE)).toBe(true);
  });

  it("throws for an unknown user", async () => {
    await expect(store.claim("00000000-0000-0000-0000-000000000000", DUE)).rejects.toThrow("claim failed");
  });
});

describe("access", () => {
  it("signed-in and signed-out clients cannot read or write the table", async () => {
    for (const client of [alice.client, anonClient()]) {
      const table = () => client.from("reminder_sends");
      const results = [
        await table().select("due_at"),
        await table().insert({ user_id: alice.id, due_at: "2026-11-01T18:00:00Z" }),
        await table().update({ sent_at: "2026-11-01T18:00:00Z" }).eq("user_id", alice.id),
        await table().delete().eq("user_id", alice.id),
      ];
      expect(results.map((r) => r.error?.code)).toEqual(["42501", "42501", "42501", "42501"]);
    }
    expect(await rows(alice)).toContain(DUE);
  });

  it("deleting the account removes its rows", async () => {
    const user = await createUser();
    expect(await store.claim(user.id, DUE)).toBe(true);
    await deleteUser(user);
    expect(await rows(user)).toEqual([]);
  });
});

describe("timer", () => {
  it("is scheduled, silent without the Vault secrets, and calls the app with them", () => {
    // Local database by default; the command fails if a check in the file raises.
    execSync("npx supabase db query --file tests/integration/reminderTimer.sql", { encoding: "utf8", stdio: "pipe" });
  });
});
