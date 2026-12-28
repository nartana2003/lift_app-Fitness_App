import * as Sentry from "@sentry/nextjs";

export async function register() {
  // No route uses the edge runtime (middleware.ts runs on nodejs too).
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
}

/** Uncaught errors in routes, server components and middleware. Does nothing without a DSN. */
export const onRequestError = Sentry.captureRequestError;
