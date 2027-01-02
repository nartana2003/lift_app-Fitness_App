import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AiMessage } from "@/lib/ai/client";
import { saveAiCall } from "@/lib/ai/usage";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// ai_calls and ai_cost_by_month (migration 0016): the app's row is accepted,
// the cost is right, and only the server can see either of them.
const feature = `it-${randomUUID()}`;
let alice: TestUser;

const message = (model: string, usage: Record<string, unknown>) => ({ model, usage }) as unknown as AiMessage;
const M = 1_000_000;
const million = { input_tokens: M, output_tokens: M, cache_creation_input_tokens: M, cache_read_input_tokens: M };
const save = (name: string, model?: string, usage: Record<string, unknown> = million) =>
  saveAiCall(() => admin, { feature: name, outcome: model ? "ok" : "no_connection", durationMs: 5, userId: alice.id, message: model ? message(model, usage) : undefined });
const cost = async (name: string) => {
  const { data, error } = await admin.from("ai_cost_by_month").select("*").eq("feature", name);
  if (error) throw error;
  expect(data).toHaveLength(1);
  return data[0];
};

beforeAll(async () => {
  alice = await createUser();
  await save(feature, "claude-sonnet-5-5", { ...million, server_tool_use: { web_search_requests: 3 } });
});

// The app never deletes from ai_calls, so the rows stay in the local test database.
afterAll(() => deleteUser(alice));

describe("access", () => {
  it("signed-in and signed-out clients cannot read or write the table or the view", async () => {
    for (const client of [alice.client, anonClient()]) {
      const table = () => client.from("ai_calls");
      const results = [
        await table().select("id"),
        await table().insert({ feature, outcome: "ok", duration_ms: 1 }),
        await table().update({ feature: "x" }).eq("feature", feature),
        await table().delete().eq("feature", feature),
        await client.from("ai_cost_by_month").select("month"),
      ];
      expect(results.map((r) => r.error?.code)).toEqual(Array(5).fill("42501"));
    }
    expect((await cost(feature)).calls).toBe(1);
  });
});

describe("ai_cost_by_month", () => {
  it("adds up tokens and web searches in dollars", async () => {
    // 2 input + 2.50 cache write + 0.10 cache read + 10 output + 3 searches at 0.01
    expect(await cost(feature)).toMatchObject({ cost_usd: 14.63, web_searches: 3, input_tokens: M, failed_calls: 0, unpriced_calls: 0, unpriced_models: null });
  });

  it("has a price for each known model", async () => {
    const totals = {
      "claude-sonnet-5-6": 14.6,
      "claude-sonnet-5": 14.7,
      "claude-sonnet-4-6": 22.05,
      "claude-opus-5-6": 29.2,
      "claude-opus-5-5": 29.2,
      "claude-opus-5": 36.75,
      "claude-opus-4-8": 36.75,
    };
    for (const [model, total] of Object.entries(totals)) {
      await save(`${feature}-${model}`, model);
      expect((await cost(`${feature}-${model}`)).cost_usd, model).toBe(total);
    }
  });

  it("shows an unknown model as unpriced, not as zero", async () => {
    const name = `${feature}-unknown`;
    await save(name, "claude-new-1");
    await save(name); // a failed call must not turn it into zero
    expect(await cost(name)).toMatchObject({ calls: 2, failed_calls: 1, cost_usd: null, unpriced_calls: 1, unpriced_models: "claude-new-1" });
    await save(name, "claude-sonnet-5-6");
    expect(await cost(name)).toMatchObject({ cost_usd: 14.6, unpriced_calls: 1 });
  });

  it("a call without an answer costs nothing", async () => {
    await save(`${feature}-failed`);
    expect(await cost(`${feature}-failed`)).toMatchObject({ calls: 1, failed_calls: 1, cost_usd: 0, unpriced_calls: 0 });
  });
});

it("deleting the account keeps the cost without the user", async () => {
  const user = await createUser();
  const name = `${feature}-deleted`;
  await saveAiCall(() => admin, { feature: name, outcome: "ok", durationMs: 1, userId: user.id, message: message("claude-sonnet-5-5", million) });
  await deleteUser(user);
  expect((await admin.from("ai_calls").select("user_id").eq("feature", name)).data).toEqual([{ user_id: null }]);
});
