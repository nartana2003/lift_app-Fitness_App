import { defineConfig } from "vitest/config";
import path from "node:path";

// Integration tests run against a local Supabase (`npx supabase start`, needs Docker).
// They are named *.itest.ts so `npm test` does not pick them up.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: {
    environment: "node",
    env: { NEXT_PUBLIC_SENTRY_DSN: "" },
    include: ["tests/integration/**/*.itest.ts"],
    // All files share one database.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
