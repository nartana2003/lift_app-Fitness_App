import type { ErrorEvent, ExhaustiveDataCollection } from "@sentry/nextjs";
import { scrubBreadcrumb, scrubEvent } from "./scrub";

/** Default Sentry parts that are not wanted: they collect contents, sessions, traces or the request itself. */
const OFF = ["Console", "LocalVariables", "LocalVariablesAsync", "RequestData", "BrowserSession", "ProcessSession", "CultureContext", "Modules", "BrowserTracing"];

/**
 * Sentry.init options shared by the browser and the server. Errors and the
 * reminder check-in only: no tracing, logs or session replay.
 */
export const monitoringOptions = (dsn: string) => ({
  dsn,
  // Replaces sendDefaultPii. The type fails the build when an SDK update adds a category.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0,
  } satisfies ExhaustiveDataCollection,
  integrations: <T extends { name: string }>(defaults: T[]) => defaults.filter((i) => !OFF.includes(i.name)),
  attachStacktrace: false,
  // Never change the app's own requests or error messages.
  tracePropagationTargets: [],
  enhanceFetchErrorMessages: false as const,
  beforeSend: (event: ErrorEvent) => scrubEvent(event),
  beforeBreadcrumb: scrubBreadcrumb,
});
