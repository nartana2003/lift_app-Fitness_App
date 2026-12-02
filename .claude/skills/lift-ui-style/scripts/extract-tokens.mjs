// Writes references/tokens.md from lift/app/globals.css so the style skill never drifts from the real CSS.
// Run from the project root: node .claude/skills/lift-ui-style/scripts/extract-tokens.mjs
import { readFileSync, writeFileSync } from "node:fs";

const css = readFileSync("lift/app/globals.css", "utf8");
const block = (selector) => {
  const start = css.indexOf(selector);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close).trim();
};
const utilities = [...css.matchAll(/@utility\s+([\w-]+)\s*\{\s*([^}]*?)\}/g)].map((m) => `- \`${m[1]}\`: ${m[2].replace(/\s+/g, " ").trim()}`);

const out = `# Design tokens (generated, do not edit)

Source: lift/app/globals.css. Regenerate with scripts/extract-tokens.mjs.

## Light (default)
\`\`\`css
${block(":root {")}
\`\`\`

## Dark (data-theme="dark")
\`\`\`css
${block(':root[data-theme="dark"]')}
\`\`\`

## Utilities
${utilities.join("\n")}
`;
writeFileSync(".claude/skills/lift-ui-style/references/tokens.md", out);
console.log("wrote references/tokens.md");
