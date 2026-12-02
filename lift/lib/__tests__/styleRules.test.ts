import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// CLAUDE.md style rules, enforced by code: monochrome tokens only, no gradients.
// Colour comes from the tokens in app/globals.css (bg-accent, text-muted, text-warn, ...).

const ROOT = process.cwd();
const BANNED_PALETTE = /\b(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|shadow|accent|caret|decoration)-(?:green|emerald|lime|teal|pink|rose|fuchsia|purple|violet|indigo|blue|sky|cyan|orange|yellow|amber|red)-\d{2,3}\b/;
// Colour blends only. A repeating-linear-gradient with hard stops is the monochrome striped hatch (WeeklyGoalsCard), not a blend.
const GRADIENT = /\bbg-(?:gradient|linear|radial|conic)-|(?<!repeating-)\b(?:linear|radial|conic)-gradient\(/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") out.push(...sourceFiles(path));
    } else if (/\.(tsx|css)$/.test(name)) out.push(path);
  }
  return out;
}

const files = [...sourceFiles(join(ROOT, "app")), ...sourceFiles(join(ROOT, "components"))];

function violations(re: RegExp): string[] {
  const found: string[] = [];
  for (const file of files) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (re.test(line)) found.push(`${file.slice(ROOT.length + 1).replace(/\\/g, "/")}:${i + 1}: ${line.trim()}`);
      });
  }
  return found;
}

describe("style rules", () => {
  it("scans the app and component source", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("uses only the monochrome tokens, no Tailwind palette colours", () => {
    expect(violations(BANNED_PALETTE)).toEqual([]);
  });

  it("uses no colour gradients", () => {
    expect(violations(GRADIENT)).toEqual([]);
  });
});
