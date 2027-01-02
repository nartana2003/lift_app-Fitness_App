/**
 * Server-only. The single wrapper around @anthropic-ai/sdk. Every AI route
 * (app/api/ai/*) goes through getAiClient() + runAi(); nothing else in the app
 * imports the SDK.
 *
 * - The key is read only from ANTHROPIC_API_KEY on the server. It is never
 *   logged, never returned, and never put into an error or result.
 * - Tests inject a fake client with setAiClientFactory(); no real key needed.
 */
import Anthropic from "@anthropic-ai/sdk";
import { aiConfiguredFrom, type AiEnv } from "./configured";
import { reportFailure } from "../monitoring/report";
import { recordAiCall } from "./usage";

/** Model for every Lift AI feature that does not name its own. */
export const AI_MODEL = "claude-sonnet-5-5";

/** Default output cap; routes return short structured JSON or a short recap. */
export const AI_MAX_TOKENS = 16000;

/** Server-side refusal fallback ("default" routing, Claude API only). */
export const AI_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type AiParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type AiMessage = Anthropic.Beta.Messages.BetaMessage;

/** What a route supplies: everything except the fields the wrapper owns. */
export type AiRequest = Omit<AiParams, "model" | "max_tokens" | "betas" | "fallbacks" | "stream"> & {
  model?: string;
  max_tokens?: number;
};

/** The narrow seam routes depend on. A fake only has to implement this. */
export interface AiClient {
  createMessage(params: AiParams): Promise<AiMessage>;
  /** The signed-in user the calls are made for; set by withAiClient, used for cost tracking only. */
  userId?: string;
}

export type AiClientFactory = (apiKey: string) => AiClient;

/**
 * Real SDK client. The key is passed explicitly so no other credential source is used.
 * The SDK's own tracing stays off: failures are reported only by runAi().
 */
export const sdkClientFactory: AiClientFactory = (apiKey) => {
  const sdk = new Anthropic({ apiKey, openTelemetry: false });
  return { createMessage: (params) => sdk.beta.messages.create(params) };
};

let factory: AiClientFactory = sdkClientFactory;

/** Test seam: swap in a fake factory; pass null to restore the real SDK. */
export function setAiClientFactory(next: AiClientFactory | null): void {
  factory = next ?? sdkClientFactory;
}

/**
 * Returns a client when the server has a key, else null (callers then answer
 * with aiUnavailable()). Always null in the browser.
 */
export function getAiClient(env: AiEnv = process.env): AiClient | null {
  if (typeof window !== "undefined") return null;
  if (!aiConfiguredFrom(env)) return null;
  return factory(env.ANTHROPIC_API_KEY!.trim());
}

/** Fill in the fields the wrapper owns: model, output cap and refusal fallback. */
export function buildParams(req: AiRequest): AiParams {
  return {
    ...req,
    model: req.model ?? AI_MODEL,
    max_tokens: req.max_tokens ?? AI_MAX_TOKENS,
    betas: [AI_FALLBACK_BETA],
    fallbacks: "default",
  };
}

/**
 * Anthropic's server-side web search tool. The _20260209 version (with
 * dynamic filtering) is the current one for AI_MODEL (claude-sonnet-5-5).
 * Only routes that need grounding in web sources add it; nothing else changes.
 */
export const AI_WEB_SEARCH_TOOL_TYPE = "web_search_20260209" as const;

export type AiWebSearchTool = Anthropic.Beta.Messages.BetaWebSearchTool20260209;

/** One block of a response's content. */
export type AiContentBlock = AiMessage["content"][number];

/** A web search tool restricted to a fixed domain list and a low search budget. */
export function webSearchTool(allowedDomains: readonly string[], maxUses: number): AiWebSearchTool {
  return { type: AI_WEB_SEARCH_TOOL_TYPE, name: "web_search", allowed_domains: [...allowedDomains], max_uses: maxUses };
}

/** Concatenated text blocks of a response (thinking and tool blocks ignored). */
export function messageText(msg: AiMessage): string {
  let out = "";
  for (const block of msg.content) if (block.type === "text") out += block.text;
  return out;
}

export type AiFailureReason = "unavailable" | "refused" | "truncated" | "rate_limited" | "error";

export type AiResult =
  | { ok: true; text: string; message: AiMessage }
  | { ok: false; reason: AiFailureReason };

/**
 * One call to Claude. Never throws: SDK errors are mapped to a reason code and
 * their messages are dropped, so nothing from the request (including the key)
 * can leak into a response. A failed call is reported to monitoring with the
 * reason and `feature` only; having no key (no client) is not a failure.
 * Every call's token usage is saved for cost tracking (usage.ts).
 */
export async function runAi(client: AiClient | null, req: AiRequest, feature = "unknown"): Promise<AiResult> {
  if (!client) return { ok: false, reason: "unavailable" };
  const started = Date.now();
  let message: AiMessage | undefined;
  const record = (outcome: string) =>
    recordAiCall({ feature, outcome, durationMs: Date.now() - started, userId: client.userId, message });
  const fail = (reason: AiFailureReason, reported: string = reason): AiResult => {
    reportFailure("ai", { feature, reason: reported });
    record(reported);
    return { ok: false, reason };
  };
  try {
    message = await client.createMessage(buildParams(req));
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return fail("rate_limited");
    if (err instanceof Anthropic.AuthenticationError) return fail("unavailable", "key_rejected");
    if (err instanceof Anthropic.APIConnectionError) return fail("unavailable", "no_connection");
    return fail("error");
  }
  // A broken proxy can answer 200 with something that is not a message.
  if (!Array.isArray(message?.content)) return fail("error");
  if (message.stop_reason === "refusal") return fail("refused");
  if (message.stop_reason === "max_tokens") return fail("truncated");
  // Newer models can give up on the JSON schema: the answer is unusable.
  if (message.stop_reason === "schema_enforcement_failed") return fail("error", "schema_failed");
  record("ok");
  return { ok: true, text: messageText(message), message };
}
