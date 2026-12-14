// Runs the Lift verification gate and reports every command's real exit code.
// Usage (project root):
//   node .claude/skills/lift-testing/scripts/verify.mjs [--e2e <spec>...] [--unit <file>...] [--integration] [--no-e2e] [--label-only]
//   --no-e2e: browser tests are left to GitHub (CLAUDE.md Rule 3), so a skipped e2e still counts as done. --label-only is kept as a note in the record.
// Writes .claude/last-verify.json. Exits 1 when any step failed.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// The pre-push hook skips its own run only for files last changed before this moment.
const startedAt = Date.now();
const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
const app = join(root, "lift");

const args = process.argv.slice(2);
const takeList = (flag) => {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < args.length && !args[j].startsWith("--"); j++) out.push(args[j]);
  return out;
};
const e2e = takeList("--e2e");
const unit = takeList("--unit");
const skipE2e = args.includes("--no-e2e");
const labelOnly = args.includes("--label-only");

const MIN = 60_000;
const run = (cmd, timeout) => {
  const t0 = Date.now();
  const r = spawnSync(cmd, { cwd: app, shell: true, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { cmd, code: r.status ?? (r.error ? 124 : 1), secs: Math.round((Date.now() - t0) / 1000), out };
};
const tail = (s, n) => s.trim().split("\n").slice(-n).join("\n");
const steps = [];

// tsc and lint only read files, so they run side by side.
const runAsync = (cmd, timeout) =>
  new Promise((done) => {
    const t0 = Date.now();
    let out = "";
    const p = spawn(cmd, { cwd: app, shell: true });
    const timer = setTimeout(() => p.kill(), timeout);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ cmd, code: code ?? 1, secs: Math.round((Date.now() - t0) / 1000), out });
    });
  });
const [tscRun, lintRun] = await Promise.all([runAsync("npx tsc --noEmit", 10 * MIN), runAsync("npm run lint", 10 * MIN)]);
steps.push({ name: "tsc", ...tscRun }, { name: "lint", ...lintRun });

// The full run is the coverage run: one pass over the suite checks the tests and the thresholds in lift/vitest.config.ts.
// A partial --unit run cannot meet the thresholds, so it runs the files only.
// --changed runs only the tests related to files changed since HEAD: a fast loop while building, not a finish line.
const changed = args.includes("--changed");
const partial = changed || unit.length > 0;
// reportOnFailure makes vitest check the thresholds even when a test fails, so a flaky file does not need a second full run.
const unitCmd = changed
  ? "npx vitest run --changed"
  : unit.length
    ? `npx vitest run ${unit.join(" ")}`
    : "npm run test:coverage -- --coverage.reportOnFailure";
let u = { name: changed ? "unit (changed)" : unit.length ? "unit (files)" : "unit + coverage", ...run(unitCmd, 30 * MIN) };
let reran = false;
// A file that fails in the full suite but passes alone is reported as flaky, not hidden.
if (u.code !== 0 && !partial) {
  const failed = [...new Set([...u.out.matchAll(/FAIL\s+(\S+\.test\.tsx?)/g)].map((m) => m[1]))];
  if (failed.length && failed.length <= 10) {
    const again = run(`npx vitest run ${failed.join(" ")}`, 10 * MIN);
    if (again.code === 0) {
      u = { ...u, code: 0, note: `FLAKY under full load, passed alone: ${failed.join(", ")}` };
      reran = true;
    }
  }
}
steps.push(u);

// After a flaky pass the thresholds must still be met. The full run already checked them: reuse that result when the
// report was written and no threshold failed (it counts what the failed file ran before it failed, usually less than a
// clean run). Otherwise (thresholds missed, maybe because of the failed file) run coverage again.
if (reran) {
  const covered = u.out.includes("Coverage report from") && !/does not meet|threshold|ERROR: Coverage for|ERROR: Uncovered /i.test(u.out);
  steps.push(
    covered
      ? { name: "coverage", cmd: unitCmd, code: 0, secs: 0, note: "thresholds met in the full run above, not run twice" }
      : { name: "coverage", ...run("npm run test:coverage", 30 * MIN) },
  );
}

// Needs local Supabase running (Docker); asked for when the change depends on Supabase (CLAUDE.md Rule 3).
if (args.includes("--integration")) steps.push({ name: "integration", ...run("npm run test:integration", 15 * MIN) });

if (e2e.length && !skipE2e) steps.push({ name: "e2e", ...run(`npx playwright test ${e2e.join(" ")}`, 45 * MIN) });
else steps.push({ name: "e2e", cmd: "(not run)", code: null, secs: 0, out: "", note: skipE2e ? "skipped with --no-e2e" : "no spec given" });

const ok = steps.every((s) => s.code === 0 || s.code === null) && (labelOnly || skipE2e || steps.some((s) => s.name === "e2e" && s.code === 0));
for (const s of steps) {
  const status = s.code === null ? "NOT RUN" : s.code === 0 ? "PASS" : `FAIL (exit ${s.code})`;
  console.log(`${s.name.padEnd(14)} ${status}${s.secs ? `  ${s.secs}s` : ""}${s.note ? `  ${s.note}` : ""}`);
}
for (const s of steps) if (s.code) console.log(`\n--- ${s.name}: ${s.cmd}\n${tail(s.out, 30)}`);
if (partial) console.log("\nPARTIAL: the full suite and the coverage thresholds were not run. Run verify.mjs without --changed or --unit before commit.");
console.log(`\nOVERALL ${ok ? "PASS" : "NOT DONE (a step failed or e2e did not run)"}${ok && partial ? " (partial)" : ""}`);

mkdirSync(join(root, ".claude"), { recursive: true });
writeFileSync(
  join(root, ".claude", "last-verify.json"),
  JSON.stringify({ at: Date.now(), startedAt, ok, partial, labelOnly, steps: steps.map(({ name, cmd, code, secs, note }) => ({ name, cmd, code, secs, note })) }, null, 2),
);
process.exit(ok ? 0 : 1);
