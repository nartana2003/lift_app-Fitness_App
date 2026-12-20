// Stop hook: enforces CLAUDE.md Rule 3 item 7. If source files under lift/ have changed since the last
// passing verify run (.claude/last-verify.json, written by the lift-testing verify script), block the stop once
// so the checks run or the gap is reported. It reminds once per set of changes, at most once every
// COOLDOWN_MS (edits by builders or other sessions keep moving the newest change time, which used to
// re-arm it on almost every turn), and never during a merge. Then it lets the stop through.
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
if (input.stop_hook_active) process.exit(0);

const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd();
const status = spawnSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=all", "--", "lift"], { encoding: "utf8" }).stdout ?? "";
const files = status
  .split("\n")
  .map((l) => l.slice(3).trim().replace(/^"|"$/g, ""))
  .filter((f) => f && /\.(ts|tsx|js|mjs|css|sql|md)$/.test(f) && !/(^|\/)(node_modules|\.next|test-results|playwright-report)\//.test(f));
if (!files.length) process.exit(0);

let newest = 0;
for (const f of files) {
  try {
    newest = Math.max(newest, statSync(join(root, f)).mtimeMs);
  } catch {
    // deleted file
  }
}

const verifyPath = join(root, ".claude", "last-verify.json");
let verified = null;
try {
  verified = JSON.parse(readFileSync(verifyPath, "utf8"));
} catch {
  // never run
}
if (verified?.ok && verified.at >= newest) process.exit(0);

// A merge in progress is a half-resolved tree: the checks cannot mean anything until it is finished.
if (existsSync(join(root, ".git", "MERGE_HEAD"))) process.exit(0);

const COOLDOWN_MS = 30 * 60 * 1000;
const noticePath = join(root, ".claude", ".stop-notice");
let seen = { newest: 0, at: 0 };
try {
  // Older versions stored just the newest change time as a number.
  const raw = JSON.parse(readFileSync(noticePath, "utf8"));
  seen = typeof raw === "number" ? { newest: raw, at: 0 } : { newest: Number(raw.newest) || 0, at: Number(raw.at) || 0 };
} catch {
  // no notice yet
}
if (seen.newest >= newest) process.exit(0);
if (Date.now() - seen.at < COOLDOWN_MS) process.exit(0);
writeFileSync(noticePath, JSON.stringify({ newest, at: Date.now() }));

const why = !verified ? "the verify script has never run" : !verified.ok ? "the last verify run did not pass" : "files changed after the last verify run";
console.log(
  JSON.stringify({
    decision: "block",
    reason: `Files under lift/ changed and ${why}. Run node .claude/skills/lift-testing/scripts/verify.mjs --changed --no-e2e, or tell the user plainly which checks were not run and why (CLAUDE.md Rule 3).`,
  }),
);
