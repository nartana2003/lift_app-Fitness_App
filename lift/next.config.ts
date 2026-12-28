import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  // E2E builds into its own folder (see playwright.config.ts) so it never overwrites .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The AI routes read their system prompts from prompts/*.md, and log-food the food names, at runtime.
  outputFileTracingIncludes: {
    "/api/**": ["./prompts/**/*.md", "./public/foods.json"],
  },
};

// Readable stack traces need all three; without them nothing is uploaded and the build is unchanged.
const { SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT } = process.env;
const upload = Boolean(SENTRY_AUTH_TOKEN && SENTRY_ORG && SENTRY_PROJECT);

export default withSentryConfig(nextConfig, {
  org: SENTRY_ORG,
  project: SENTRY_PROJECT,
  authToken: SENTRY_AUTH_TOKEN,
  // Uploaded maps are deleted from the build, so the source is never public.
  sourcemaps: upload ? { delete: true } : { upload: false },
  release: upload ? {} : { create: false, finalize: false },
  // A failed upload must not stop a deploy.
  errorHandler: (err) => console.warn("Sentry source map upload failed:", err.message),
  telemetry: false,
  silent: true,
  // Errors only: no tracing, so no build-time instrumentation of libraries either.
  bundleSizeOptimizations: { excludeTracing: true, excludeDebugStatements: true },
  buildTimeInstrumentation: false,
  routeManifestInjection: false,
  suppressOnRouterTransitionStartWarning: true,
});
