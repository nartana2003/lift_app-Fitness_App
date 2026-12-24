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



## Yearly check of the research behind the tooltips

A scheduled AI agent runs every 12 months and checks whether there is newer guidance for the sources quoted in the app's tooltips.

- Sources to watch: the ACSM position stand on resistance training (Weekly Goals, currently 2026, https://doi.org/10.1249/MSS.0000000000003897) and the WHO physical activity guidelines (cardio goal, currently 2020, https://doi.org/10.1136/bjsports-2020-102955).
- It reports what changed, with a link to the source. It must open and read the source, and say so if it could not.
- Nothing in the app is updated until the developer approves it.

How approval works:

1. Once a year the agent checks ACSM and WHO.
2. If something is newer, it opens a GitHub issue with the current tooltip, the proposed one, what changed and the source link. If nothing is newer, it does nothing.
3. The developer reads it, opens the link and comments "approve" or "no".
4. Only after "approve" is the change built, tested and merged. Approval must come before building, because passing changes are merged automatically.

When setting it up:

- Post the issue as a bot, so GitHub sends an email (it usually does not for issues posted under your own account).
- Count only a comment from the developer's account as approval.


# Split+Routine buider
-Uses AI to study goals, priorities,equipment, days available etc and suggest a split with some exercises in it
-There should be a way to refine and existing split also
-The logic for this seems hard to mock-up ngl

# Progress Tab
-The bar chart for weekly progress looks weird I wanna change back to OG
-The Inivisual charts of exercises also fix UI looks weird ass
-I wanna add that Weekly and Monthly Progfress views when you tap them like Lyfta has

# Catch-Up
-Should catch-up shpw projected in the Progeress chart if user has not added the suggested exercise?

# Calorie Counter
- Like Cal AI with text and voice
-Great UI probs a tab in Lift app
- Plan and mockup pictures: `docs/calorie-tracker/plan.md`. Read it first. It covers how the AI works, the food databases, the maths, goals and every screen decision
- Not approved for building yet

# Some Observability 
-Add some obseravbility to make this 