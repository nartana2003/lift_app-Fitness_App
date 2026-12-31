---
name: lift-ui-style
description: Lift UI and style rules (colours, tokens, components, layout). Load before writing or reviewing any screen or component in lift/.
---

# Lift UI style

Read before writing or judging any UI. The source of truth for colours is `lift/app/globals.css`; `references/tokens.md` is generated from it by `scripts/extract-tokens.mjs` (re-run it after the CSS changes). Component and class reference: `references/components.md`.

## Rules (from CLAUDE.md)
- White background, black accent, monochrome greys for everything else. Use only the token classes (`bg-bg`, `bg-surface`, `bg-surface-2`, `border-border`, `text-text`, `text-muted`, `bg-faint` (third grey, chart bars only), `bg-accent`, `text-accent-ink`). Never a raw hex or a Tailwind palette colour such as `bg-green-500`.
- No green, no pink, no other accent. No gradients. No heatmap on Progress. A new colour is allowed only when the user asked for it and approved it in a mockup (`ui-mockup` skill); add it as a token and list it here.
- Status colours exist only as tokens: `text-warn` (amber) for warnings and messages, `text-bad` (red) for destructive or error. Do not add more.
- Dark theme is monochrome and switched by `data-theme="dark"`; tokens already cover it, so never hard-code light-only colours.
- Never use emojis: not in UI text, graphics, code comments, commit messages or docs. Graphics are inline SVG (see existing icons, `strokeWidth` 1.8 to 2.2, `strokeLinecap="round"`) or the existing icon components.
- The This Week strip uses round circle tiles, never rectangles.
- Mirror Lyfta's layout and flow, never its branding or artwork.

## Layout
- Mobile first at about 390px wide, and it must also work on desktop. No fixed widths that overflow, no horizontal page scroll, tap targets at least 44px.
- Inputs are 16px (prevents iOS zoom). Screens use `pt-safe` and `pb-safe` for notch and home bar.
- Match neighbouring screens: spacing, `rounded-xl` or `rounded-2xl` corners, type sizes. Optional sections use the `Collapsible` pattern.

## Accessibility
- Real `<button>` elements with a visible label; icon-only controls get `aria-label`.
- Inputs have a label or `aria-label`. Focus stays visible. Toggles use `role="switch"` or `role="checkbox"` with `aria-checked`.

## Checklist before reporting a UI change done
1. Colours: only tokens. 2. No emoji. 3. Reused existing classes and components. 4. Works at 390px and on desktop. 5. Labels and `aria-label` present. 6. An e2e spec drives the screen (see `lift-testing`).
