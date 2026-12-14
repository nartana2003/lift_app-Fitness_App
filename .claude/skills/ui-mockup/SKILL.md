---
name: ui-mockup
description: Screenshot the current Lift screen and offer 2-3 HTML mockup options before any visual UI change (colour, shape, spacing, layout, new or restyled component). Use before editing UI code. Not for small tweaks.
---

# UI mockup

Runs in the main conversation, never inside the `builder` agent, because it has to wait for the user. No app code changes until the user approves an option.

## When to skip
Small tweaks skip this skill and go straight to `builder` (sonnet): wording or label changes, a small nudge to size or spacing, alignment fixes, and visual bugs with one obvious fix. Also skip when the user says "just do it". A new colour, a new shape, a layout change or a new component is never a small tweak.

## View
Always use the iPhone SE view (375x667) for screenshots, mockup options and the after-build comparison, unless the user asks for another size.

## Steps
1. Load `lift-ui-style`.
2. Screenshot the current screen from the deployed Vercel app.
   - URL: https://liftapp-seven.vercel.app/
   - In PowerShell: `.claude/skills/ui-mockup/scripts/shoot-live.ps1 <name> /,/progress`. It saves light and dark images in iPhone SE view to `.claude/mockups/<name>/`, one screen high.
   - If it says not signed in, run it with `-Login` and have the user sign in and close that window. Never ask for or type their password.
   - It holds the user's real data: only navigate and look. Never add, edit, delete or submit anything.
   - It shows what is deployed. Use the script below instead when the screen has unpushed changes, the state cannot be reached without changing data, or no browser tool can reach the site.

   Fallback, from the project root (needs Node.js and `lift/node_modules`):
   `node .claude/skills/ui-mockup/scripts/shoot.mjs <name> <route>...`
   - Write routes without the leading slash (`progress`, `routines/new`, `.` for home).
   - It builds the app first, so it takes a few minutes. `--no-build` reuses that build if no code changed since. `--desktop` adds a desktop size.
   - If the thing being changed needs data or clicks to appear, write a setup module in the scratchpad (`export default async (page, route) => {}`) and pass `--setup <file>`. Copy the seeding steps from the closest spec in `lift/e2e/`.
   - Read the PNGs and check the thing being changed is visible. If it is not, fix the setup and retake. Never mock a screen from memory; if it cannot be captured, say so.
3. Write `.claude/mockups/<name>/mockup.html`: self-contained, no external assets.
   - Show the current screenshot (`<img>` with a relative path), then options A, B and C (at least 2) beside it, 375px wide each.
   - Build the options with the real token values from `lift/app/globals.css` and the real classes' sizes and corners, with a light/dark switch.
   - Make the options clearly different, and give each a one-line trade-off.
   - No emojis.
4. Colours: keep every option within white, black and greys. Offer a new colour only when the user asked for one.
5. Open the file (`Start-Process` in PowerShell), give the user the path, ask which option they want, and stop. Apply feedback to the mockup and ask again until one is approved.
6. Hand the approved option to `builder` with the mockup path, the option letter and the exact values (colours, radius, sizes). Then follow the normal steps in `CLAUDE.md` (reviewer, committer).
7. If the approved option adds a colour, the same builder task must add it as a token in `lift/app/globals.css` (light and dark), re-run `.claude/skills/lift-ui-style/scripts/extract-tokens.mjs`, and record the approved colour and where it may be used in `CLAUDE.md` (Styling rules) and `lift-ui-style`.
8. After building, screenshot the screen again and compare it with the approved option. Use Vercel once the change is merged and the deploy has finished, or the script before that. Report any difference.
