# Design tokens (generated, do not edit)

Source: lift/app/globals.css. Regenerate with scripts/extract-tokens.mjs.

## Light (default)
```css
--bg: #ffffff;
  --surface: #ffffff;
  --surface-2: #f3f4f6;
  --border: #e5e7eb;
  --text: #111827;
  --muted: #6b7280;
  --accent: #111111;
  --accent-ink: #ffffff;
  --good: #111111;
  --warn: #d97706;
  --bad: #dc2626;
  --body: #d1d5db; /* muscle-icon silhouette */
  --faint: #a9afba; /* third grey, for chart bars */
```

## Dark (data-theme="dark")
```css
--bg: #0a0a0a;
  --surface: #141414;
  --surface-2: #1f1f1f;
  --border: #2a2a2a;
  --text: #f5f5f5;
  --muted: #a3a3a3;
  --accent: #f5f5f5;
  --accent-ink: #0a0a0a;
  --good: #404040;
  --warn: #f59e0b;
  --bad: #f87171;
  --body: #3f3f46;
  --faint: #5f5f5f;
  color-scheme: dark;
```

## Utilities
- `card`: @apply rounded-2xl bg-surface border border-border;
- `btn`: @apply inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 font-semibold active:scale-[0.98] transition disabled:opacity-50;
- `btn-primary`: @apply btn bg-accent text-accent-ink;
- `btn-ghost`: @apply btn bg-surface-2 text-text;
- `chip`: @apply rounded-full border border-border px-3 py-1.5 text-sm whitespace-nowrap;
- `chip-on`: @apply chip bg-accent text-accent-ink border-accent;
- `field`: @apply w-full rounded-xl bg-surface-2 border border-border px-3 py-2.5 outline-none focus:border-accent;
- `field-compact`: @apply w-auto shrink-0 rounded-lg bg-surface-2 border border-border px-3 py-1.5 text-base outline-none focus:border-accent;
- `hatch`: mask-image: repeating-linear-gradient(135deg, #000 0 3px, #0003 3px 6px);
- `no-scrollbar`: scrollbar-width: none; &::-webkit-scrollbar { display: none;
