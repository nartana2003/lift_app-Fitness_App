import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabaseReminderStore } from "@/lib/push/reminderJob";
import { summariesDue } from "@/lib/push/summaryPush";
import { admin, createUser, deleteUser, type TestUser } from "./local";

// Summary notifications share reminder_sends (migration 0011) with the gym
// reminders. A month that ends on a Sunday has all three due at 20:00.
const store = supabaseReminderStore(admin);
const REMINDER = "2027-01-31T20:00:00.000Z";
const [week, month] = summariesDue(new Date(REMINDER), "UTC");
let user: TestUser;

beforeAll(async () => {
  user = await createUser();
});

afterAll(async () => {
  await deleteUser(user);
});

describe("summary sends", () => {
  it("the reminder and both summaries of the same minute are each claimed once", async () => {
    for (const at of [REMINDER, week.claimAt, month.claimAt]) {
      expect(await store.claim(user.id, at), at).toBe(true);
      expect(await store.claim(user.id, at), at).toBe(false);
    }
    await store.release(user.id, week.claimAt);
    expect(await store.claim(user.id, REMINDER)).toBe(false);
    expect(await store.claim(user.id, month.claimAt)).toBe(false);
    expect(await store.claim(user.id, week.claimAt)).toBe(true);
  });

  it("only a finished workout inside the period counts", async () => {
    const add = async (started_at: string, ended_at: string | null) => {
      const { error } = await admin.from("workouts").insert({ id: randomUUID(), user_id: user.id, started_at, ended_at });
      if (error) throw error;
    };
    const has = () => store.hasWorkout!(user.id, week.from, week.to);
    await add("2027-01-24T23:00:00Z", "2027-01-24T23:50:00Z");
    await add("2027-01-31T19:00:00Z", null);
    expect(await has()).toBe(false);
    await add("2027-01-31T10:00:00Z", "2027-01-31T11:00:00Z");
    expect(await has()).toBe(true);
  });
});
