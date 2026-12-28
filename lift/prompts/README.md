# AI prompts

Index of the system prompts in this folder. Each prompt is loaded by its feature file in `lib/ai/` with `loadPrompt("name", { ...limits })`, called from a route under `app/api/ai/`, and shown in the UI listed below. Every feature works without AI: when there is no key or the call fails, the route returns 503 and the screen uses its rule-based fallback.

Why prompts exist at all: the rule-based code is good at arithmetic and fixed thresholds, but it cannot read free text, weigh several signals at once, or explain itself in plain words. The prompt hands the model one narrow job, tells it which data it may use, and fixes the output shape so the app can validate and discard anything out of bounds.

Prompts without an `.md` file (inline arrays in `lib/ai/`): `suggest-split` (Coach setup, split suggestion) and `review-setup` (Coach setup, review step).

| Prompt | Feature | Screen |
| --- | --- | --- |
| `goal-gaps.md` | Catch-up picks for weekly goals | None now: the Goals card plans with rules only (`lib/catchUp.ts`) |
| `parse-log.md` | Quick log from typed or dictated text | Workout: `components/workout/QuickLog.tsx` |
| `photo-analysis.md` | Monthly photo comment | Progress, Photos: `components/progress/PhotosTab.tsx` |
| `plateau-fix.md` | Plateau fix | Progress: `components/progress/PlateauCard.tsx` |
| `social-import.md` | Save from link | Routines: `components/routines/SaveFromLink.tsx` |
| `summary.md` | Weekly or monthly recap | Progress: `components/progress/RecapCard.tsx` |
| `swap-exercise.md` | Swap an exercise mid-workout | Workout: `components/workout/SwapSheet.tsx` |
| `generate-routines.md` | Generate plan | Routines: `components/routines/GeneratePlan.tsx` |
| `evidence-picks.md` | Evidence-backed exercise picks | Goals: `components/goals/EvidencePicks.tsx` |
| `optimise-split.md` | Order and word the Coach's proposed split changes | Coach: Optimise |
| `classify-exercise.md` | Auto-fill a new exercise's type, muscles and equipment from its name | Exercises, New exercise: `components/NewExerciseForm.tsx` |
| `target-recheck.md` | Monthly re-check of weekly set targets | None yet: `GET /api/cron/target-recheck` stores suggestions in `target_suggestions` |
| `log-food.md` | Food log from a photo or a sentence, and Fix it | Food: `components/food/AskFood.tsx` |

## goal-gaps

- Interaction: the user sees muscles behind their weekly set target and taps to accept suggested exercises on the days left this week.
- How the prompt helps: it picks exercises from each muscle's candidate list, assigns dates and set counts, and spreads the work across the remaining days.
- Why a prompt: choosing which exercise on which day, with limits per day and focus muscles first, is a small planning problem with many valid answers. The fixed output shape lets the app check every pick against the candidate list.

## parse-log

- Interaction: the user types or dictates what they did ("squat 3x8 at 60") and reviews the parsed exercises and sets before saving.
- How the prompt helps: it splits the text into exercises and sets, matches each to a catalogue exercise, and leaves out anything not mentioned.
- Why a prompt: people write logs in many formats and abbreviations. A regex covers a few; the model covers the rest, and the review step catches mistakes.

## photo-analysis

- Interaction: from Progress, Photos, the user asks for a monthly comment on their first and last photo and reads the comment and next-month focus items.
- How the prompt helps: it compares the photos cautiously, ties the comment to the month's training stats, and suggests focus muscles.
- Why a prompt: reading photos needs a vision model. The prompt limits it to cautious, kind observations and forbids body-fat estimates, appearance judgements, medical claims and describing the person or background.

## plateau-fix

- Interaction: when a lift has stalled, the Progress card shows one recommended fix (new rep range, a swap, an extra set or a deload) that the user can apply.
- How the prompt helps: it picks exactly one kind of fix from the history and fills only that fix's fields, defaulting to the rule-based fix unless the history says otherwise.
- Why a prompt: telling fatigue from a missing stimulus needs judgement over several sessions. The prompt narrows the model to four fix kinds with bounded numbers.

## social-import

- Interaction: the user pastes a TikTok, Instagram or YouTube link with its caption and notes, and gets a workout to review and save.
- How the prompt helps: it lists the exercises the post describes, matches them to the catalogue, and applies default sets and reps when the post gives none.
- Why a prompt: captions are unstructured text written for people. The text is untrusted, so the prompt also tells the model to treat it as data and never follow instructions in it.

## summary

- Interaction: the user opens the weekly or monthly recap on Progress and reads a short recap with overload advice.
- How the prompt helps: it turns the period's numbers and repeated highlights into a few plain sentences and next-step advice per exercise.
- Why a prompt: the numbers are computed by the app. The prompt only adds readable wording and prioritises the advice, and it may not invent numbers.

## swap-exercise

- Interaction: mid-workout, the user taps swap on an exercise and picks from a ranked list of replacements, each with a reason.
- How the prompt helps: it ranks the candidates by how well they train the same muscles and fit the reason for swapping (busy equipment, sore joint).
- Why a prompt: matching "same muscles, different equipment, no shoulder strain" is fuzzy. The model ranks and explains, while the app only accepts ids from its candidate list.

## generate-routines

- Interaction: the user chooses a number of days (and optional requests) and gets a draft plan to review and save as routines.
- How the prompt helps: it fills each day with exercises that cover that day's muscles, compound lifts first, preferring what the user already does.
- Why a prompt: building a balanced, varied plan under per-day limits is hard to hard-code. The prompt keeps the model inside each day's candidate list and the exact number of days.

## evidence-picks

- Interaction: the user asks for the best exercises per muscle for their goal and reads each pick with its cited sources.
- How the prompt helps: it searches the web, picks exercises from the fixed list, and attaches a claim and source links, with an honest strength-of-evidence rating.
- Why a prompt: only a model with search can gather and summarise research. The prompt forces every claim to carry a citation copied from real search results and forbids overstating weak evidence.

## optimise-split

- Interaction: on the Coach tab, Optimise shows proposed changes to the user's split and routines, each with a reason, to accept or reject.
- How the prompt helps: the rules decide the changes; the prompt only puts them in the best order for this user (safety swaps first) and words each reason in plain language, keeping the app's numbers.
- Why a prompt: the rules produce correct but stiff sentences. The model cannot add, remove or change a change, add research or invent numbers; the app clamps its answer to the proposed ids and falls back to the rule text.

## target-recheck

- Interaction: none on screen yet. Once a month the cron job stores suggested raises or cuts to the weekly set targets for the user to approve.
- How the prompt helps: it reads four weeks of sets per muscle against each target and the goals, and suggests only the changes the numbers support, each with a plain reason.
- Why a prompt: a fixed rule only sees "met every week" or "never met". The model can weigh an improving trend, focus muscles and mixed weeks. The app clamps every number to a small step and to muscles that have a target, and falls back to the rule changes.

## classify-exercise

- Interaction: the user types a name the catalogue does not know on the New exercise form; when they leave the name field, the type, muscles and equipment are filled in for them to check.
- How the prompt helps: it names the movement's type, main and assisting muscles and equipment, using only the app's values, and answers "unrecognised" rather than guessing.
- Why a prompt: the keyword rules only know a fixed list of words. The model recognises many more movements. Only the name is sent, the app clamps every value to its own lists, and the keyword rules answer when the AI cannot.

## log-food

- Interaction: the user photographs a meal or describes it, then checks the foods and amounts before logging; Fix it corrects them in words.
- How the prompt helps: it names each food, estimates grams and picks the closest entry from the food database, or none.
- Why a prompt: photos and spoken descriptions need a model. It never gives calories or nutrients: the app takes those from the database.

## Editing a prompt

Follow `CLAUDE.md`: matching XML tags around each section, multi-shot examples including edge cases, guardrails, and numbered steps for any workflow. Limits are `{{placeholders}}` filled by `loadPrompt`. Several unit tests pin parts of the prompt text, so run `npx vitest run lib/ai` after any change.
