# To do: feature ideas

Ideas that are agreed but not built yet. Move an item out when it is started.

## AI-drafted replies to feedback

When a user replies to their feedback in the app, an AI writes a suggested answer and the developer sends it with one tap.

- The draft is only a suggestion. Nothing is posted until the developer approves it, so the reply always goes out under the developer's control.
- It is a Developer-side feature, opt-in, and needs an AI key. Without a key the feature is simply absent (the rule-based fallback is to reply by hand as today).
- Drafts must never promise dates, fixes or features on their own. The developer edits before sending.
- Server route under `app/api/ai/` with its prompt in `lift/prompts/` (follow the prompt rules in CLAUDE.md), with a per-user rate limit and a byte cap like the existing feedback routes.
- Feedback issues are public on GitHub, so the drafting prompt must only see the thread text, never the user's email or name.
- Decide where the developer sees the draft and the approve button (for example a small admin view or a notification action), since replies are posted with the owner token and the `User:` prefix marks the user's own replies.
