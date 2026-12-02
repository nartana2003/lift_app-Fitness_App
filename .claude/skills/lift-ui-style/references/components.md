# Components and classes to reuse

Utility classes (defined in `lift/app/globals.css`, see `tokens.md`):
- `card`: rounded-2xl, surface background, border.
- `btn`, `btn-primary` (black), `btn-ghost` (grey): buttons. Compact variant: add `py-2 text-sm`.
- `chip`, `chip-on`: pill toggles and small actions. Selected state is `chip-on` (black).
- `field`: text, time, select and number inputs.
- `no-scrollbar`: hides a scrollbar on horizontal scrollers.
- `pt-safe`, `pb-safe`: safe-area padding.

Components in `lift/components/`:
- `Collapsible` (title, subtitle, icon, defaultOpen, grouped): the pattern for any optional section.
- `PageHeader`: screen title bar.
- `MuscleIcon`: muscle graphics (react-body-highlighter based); use it instead of new artwork.
- `PasswordField`: password input with a show/hide eye.
- `TabBar`: bottom tabs (Home, Exercises, Progress, Profile). Do not add a tab.
- `planner/WeekStrip`: the This Week strip, round circle tiles.

Messages: error or warning text is `text-sm text-warn`; destructive actions use `text-bad`; helper text is `text-xs text-muted`.
