// Shared Vitest setup. Runs for every test file, node or jsdom.
import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";

// React Testing Library is only loaded in DOM environments (files that opt in
// with `// @vitest-environment jsdom`), so node-only tests stay lightweight.
if (typeof window !== "undefined") {
  const { cleanup, configure } = await import("@testing-library/react");
  afterEach(() => cleanup());
  // findBy and waitFor give up after 1 s by default. Rendering the body-map SVGs in
  // jsdom plus Dexie live-query round trips takes 1 to 2.5 s with the whole suite
  // running in parallel, so waits that pass alone timed out under load.
  configure({ asyncUtilTimeout: 5000 });
}
