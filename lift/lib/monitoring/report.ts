/**
 * Reports failures the app handles quietly (AI, cron, push, sync) and screens
 * that crashed. Does nothing until Sentry is started with a DSN
 * (instrumentation.ts, instrumentation-client.ts), and never throws.
 */
import * as Sentry from "@sentry/nextjs";
import { FAILURE_MESSAGES, type FailureKind } from "./scrub";

/** Names, codes and counts only. Never put a message, an id or user data here (scrub.ts drops other keys). */
export type FailureDetails = {
  feature?: string;
  reason?: string;
  job?: string;
  table?: string;
  code?: string;
  failed?: number;
};

/** The same failure is sent once per hour from one server or tab, so a job that fails every 5 minutes cannot use up the quota. */
const REPEAT_MS = 60 * 60_000;
const lastSent = new Map<string, number>();

/** `error` adds its type and stack; its message is removed by scrub.ts unless it is a known fixed text. */
export function reportFailure(kind: FailureKind, details: FailureDetails, error?: unknown): void {
  try {
    if (!Sentry.getClient()) return;
    // The count is left out, so runs with different counts stay one issue.
    const fingerprint = [kind, ...Object.values(details).filter((v) => typeof v === "string")];
    const key = fingerprint.join("|");
    const now = Date.now();
    if (now - (lastSent.get(key) ?? -Infinity) < REPEAT_MS) return;
    lastSent.set(key, now);
    const context = { level: "error" as const, fingerprint, tags: { kind, ...details } };
    if (error === undefined) Sentry.captureMessage(FAILURE_MESSAGES[kind], context);
    else Sentry.captureException(error, context);
  } catch {
    // Monitoring must never break the thing it watches.
  }
}

/** A crashed screen. An error with a digest came from the server, which already reported it. */
export function reportCrash(error: unknown): void {
  if (error instanceof Error && "digest" in error) return;
  Sentry.captureException(error);
}
