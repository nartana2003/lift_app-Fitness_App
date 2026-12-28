import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  // tsconfig has jsx: "preserve" for Next.js; tests need JSX compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // Default stays node. Component tests opt in per file with a
    // `// @vitest-environment jsdom` docblock.
    environment: "node",
    // Tests never send monitoring events.
    env: { NEXT_PUBLIC_SENTRY_DSN: "" },
    // The suite has ~170 files; on a loaded machine the 5 s default times out tests that pass alone.
    testTimeout: 20000,
    // Each jsdom worker takes a few hundred MB. On the 8 GB dev machine the default (about 7 workers)
    // runs out of memory and workers time out at startup, so cap it locally. CI keeps the default.
    maxWorkers: process.env.CI ? undefined : 3,
    setupFiles: ["./vitest.setup.ts"],
    // Only measured by `npm run test:coverage`; plain `npm test` does not collect coverage.
    coverage: {
      provider: "v8",
      include: ["lib/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "app/**/*.{ts,tsx}"],
      exclude: ["**/__tests__/**", "**/*.test.{ts,tsx}", "**/*.d.ts"],
      // Floors at today's level; raise branches and functions to 90 as coverage grows.
      thresholds: { lines: 90, statements: 90, branches: 88, functions: 87 },
    },
  },
});
