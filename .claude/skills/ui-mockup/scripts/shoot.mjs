// Screenshots the current app for a UI mockup. Run from the project root:
//   node .claude/skills/ui-mockup/scripts/shoot.mjs <name> <route>... [--setup file.mjs] [--desktop] [--no-build]
// Builds with the keys blank (local-only mode, like the e2e config), never `next dev`.
// --setup: a module whose default export `async (page, route) => {}` seeds data or
// clicks through to the state to capture.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const app = join(root, "lift");
const { chromium } = createRequire(join(app, "package.json"))("@playwright/test");

const args = process.argv.slice(2);
const flag = (f) => args.includes(f) && !!args.splice(args.indexOf(f), 1);
const desktop = flag("--desktop");
const noBuild = flag("--no-build");
let setup;
const at = args.indexOf("--setup");
if (at >= 0) setup = (await import(pathToFileURL(resolve(args.splice(at, 2)[1])))).default;
// Git Bash rewrites "/progress" into a Windows path, so routes are accepted
// without the leading slash ("progress", or "." for home).
const [name, ...routes] = args;
if (!name || !routes.length) {
  console.error("usage: shoot.mjs <name> <route>... [--setup file.mjs] [--desktop] [--no-build]");
  process.exit(1);
}

// 3150 is already listed in lift/tsconfig.json, so the build does not edit it.
const PORT = 3150;
const env = {
  ...process.env,
  NEXT_DIST_DIR: `.next-e2e-${PORT}`,
  NEXT_PUBLIC_SUPABASE_URL: "",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
  SUPABASE_SERVICE_ROLE_KEY: "",
  ANTHROPIC_API_KEY: "",
  GITHUB_FEEDBACK_TOKEN: "",
};
const next = join(app, "node_modules/next/dist/bin/next");

if (!noBuild) {
  const build = spawnSync(process.execPath, [next, "build"], { cwd: app, env, stdio: "inherit" });
  if (build.status !== 0) process.exit(1);
}

const base = `http://localhost:${PORT}`;
if (await fetch(base).then(() => true, () => false)) {
  console.error(`Port ${PORT} is already in use`);
  process.exit(1);
}
const server = spawn(process.execPath, [next, "start", "-p", String(PORT)], { cwd: app, env, stdio: "ignore" });
let browser;
try {
  for (let i = 0; ; i++) {
    if (await fetch(base).then(() => true, () => false)) break;
    if (i > 60) throw new Error("server did not start");
    await new Promise((r) => setTimeout(r, 1000));
  }
  const out = join(root, ".claude/mockups", name);
  mkdirSync(out, { recursive: true });
  browser = await chromium.launch({ channel: "chrome" });
  const sizes = { mobile: { width: 375, height: 667 } };
  if (desktop) sizes.desktop = { width: 1280, height: 800 };
  for (const [size, viewport] of Object.entries(sizes)) {
    for (const route of routes) {
      const path = `/${route.replace(/^[./]+/, "")}`;
      const context = await browser.newContext({ viewport, baseURL: base });
      const page = await context.newPage();
      await page.goto(path, { waitUntil: "networkidle" });
      if (setup) await setup(page, path);
      for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await page.waitForTimeout(400);
        const file = join(out, `${path.slice(1).replaceAll("/", "-") || "home"}-${size}-${theme}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(file);
      }
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.kill();
}
