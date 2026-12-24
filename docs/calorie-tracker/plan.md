# Calorie tracker plan

Status: mockup being reviewed, not approved for building. Do not write app code for this until the user says to build it.

- Pictures of every screen: `screens-1.png` and `screens-2.png` in this folder
- Tap-through version: https://claude.ai/artifact/CX9TktCk67PwN1K8zoKME2 (private to its owner)

## Decided on 2026-12-24

These win over anything else in this file or in the pictures.

- **Users:** the owner and a few friends. Each account has its own goals, diet and supplements. AI use is limited per account.
- **Meal photos:** kept and synced. Shrink before upload and keep private to the account.
- **Voice:** "Say it" opens a text box and the user taps the iPhone keyboard's mic. No transcription service and no Listening screen for now.
- **Supplements:** daily supplements are set once and count every day. Vitamin D is not added to the 13.
- **Common gaps from USDA:** store a small set of USDA foods on the phone with the Australian file, so they work offline. A name search of Release 3 on 2026-12-24 found no roti or chapati, black beans, refried beans, paneer, toor or urad dal, or cooked dal or burrito dishes. USDA has roti and a generic dal. The others have not been checked there.
- **Home-cooked dishes:** describe the ingredients and number of serves once, save it, then log a serve in one tap.
- **Targets:** Mifflin-St Jeor, activity factor 1.2 to 1.725, protein 1.6 g per kg, calories +10% to build muscle or -15% to lose fat. The user can override.
- **Caloric intake measurement:** stays manual. Food logs do not fill it.
- **Tab bar:** six tabs, as in the pictures.
- **Diet:** a preference (anything, vegetarian, vegan, pescatarian) and a "never suggest" list. It affects targets and suggestions, never what can be logged. The owner eats everything.
- **Reminders and "what can I eat now":** built after basic logging. At most one message a day, about protein and two or three chosen nutrients. Check that dinner is logged before calling something low. Suggest from the user's own foods first, then a short list per nutrient.
- **New screens:** mock up and approve before building screen code: first-time setup, Edit goal, editing a logged meal, supplements, diet, photo errors and an empty day.

## What it is

Food logging inside Lift, mainly by voice and photo, so nothing has to be typed by hand. It covers calories, macros, and vitamins and minerals such as iron, B12, copper and zinc.

## How it works

1. The user takes a photo, talks, types a sentence, scans a barcode or picks a saved food.
2. Speech is turned into text first.
3. Claude names each food, estimates the amount and picks the closest match from the food database.
4. The app looks up that food's values per 100 g and does the maths.
5. The user checks it on one screen, fixes anything wrong and logs it.

**Claude never supplies the nutrition numbers.** It only says which food and how much. The numbers come from a database and the app calculates them:

    amount of a nutrient = value per 100 g x grams / 100

Example: firm tofu has about 2.7 mg of iron per 100 g (USDA), so 200 g is 5.4 mg and 500 g is 13.3 mg (from the unrounded 2.66). Each meal is the sum of its foods, times the number of serves. Each day is the sum of its meals.

Cups, slices, tablespoons and ounces are converted to grams first, using a weight for that food.

The weakest part is guessing amounts from a photo. A photo also cannot show cooking oil, butter or sugar in a drink. So guesses are labelled "Rough guess", and nothing is logged until the user taps Log it.

## Food databases, in the order they are checked

| Source | Used for | Need to know |
|---|---|---|
| The user's saved foods and My foods | Anything eaten before | Instant, works offline |
| [Australian Food Composition Database, Release 3](https://www.foodstandards.gov.au/science-data/food-nutrient-databases/afcd/australian-food-composition-database-download-excel-files) | Main source for ordinary foods | 1,588 foods as Excel files, so import it rather than call it. FSANZ's [licence](https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement) asks for credit, a link to the licence, its data limitation statement, and the same licence on anything derived from the data. Confirm the terms for Release 3 |
| [USDA FoodData Central](https://fdc.nal.usda.gov/api-guide) | Foods the Australian one lacks | Free key, kept on the server. 1,000 requests an hour. Public domain, credit requested |
| [Open Food Facts](https://openfoodfacts.github.io/openfoodfacts-server/api) | Barcodes | Free. 15 product lookups a minute per IP address, so keep a copy of what was looked up. Needs an app name and contact in the request. Open Database License. Entered by volunteers, so it can be wrong or incomplete |

A missing value is stored as missing, never as zero. Packaged foods often have no iron, B12, copper or zinc listed: show "Not listed", and say how many foods had no vitamin data.

## Goals

- **Calories and protein** are worked out from what Lift already stores: weight and height (`measurements`), birth date and gender (`profiles`), training goal and sessions per week. The user can accept or change them.
- **Missing today:** how active the user is outside the gym. Ask once, the first time Food opens.
- **Proposed formula:** Mifflin-St Jeor for resting calories, times an activity factor, adjusted for the training goal. Agree the activity factors and the protein target before building.
- If gender is blank, "other" or "prefer not to say", let the user enter a calorie goal instead of guessing.
- **Vitamins and minerals** use the [Australian daily intakes](https://www.nhmrc.gov.au/sites/default/files/images/Nutrient-reference-aus-nz-executive-summary.pdf) for the user's age and sex. The targets in the mockup are samples for one group.
- They are estimates from food, not a test for a deficiency. The screens say so.

## Nutrients

- **Macros:** calories, protein, carbs, fat, fibre, sugar, sodium.
- **Vitamins and minerals (13):** iron, B12, copper, zinc, calcium, magnesium, folate, vitamin C, iodine, selenium, vitamin A, potassium, omega-3.
- The user picks which of the 13 to track. The choice applies to the Food swipe cards, the full list, the meal screens and Progress. Every value is saved either way, so one can be turned on later.

## Screens and decisions

- **Home:** one slim line with calories left, a mic and a camera.
- **Food tab, for today:** its own tab with an apple icon (not a knife and fork). Day strip, calories card with a ring, swipe cards, logged foods, plus button.
- **Plus menu:** Say it, Photo, Barcode, Food database.
- **Check and log:** the only review screen. There is no separate "Does this look right?" step. Shows serves, calories, nutrients on swipe pages and the ingredients.
- **Edit ingredient:** opens when an ingredient is tapped. Pick g, oz, cup or the food's own size, change the amount, delete.
- **Fix it:** one input bar, mic on the right like a chat app. The mic becomes a send arrow once there is text. Spoken words land in the bar to check before sending.
- **Food database:** tabs All, My foods and Saved foods (no My meals tab). Search also takes a sentence such as "two eggs and a banana". Manual add and Voice log at the bottom. Saved meals go in Saved foods.
- **Progress, for trends:** a Food sub-tab with calorie and protein history, then 7-day nutrient averages with the low ones first.
- **Left out on purpose:** Health Score, streaks, badges, Groups, the Wrapped banner, thumbs rating, share.
- Look: Lift's own black, white and grey. Cal AI is a reference for layout only.

## Building it in Lift

- **AI:** use the existing Claude client (`lift/lib/ai/client.ts`) and server routes under `app/api/ai/`, with prompts in `lift/prompts/`. Photo analysis and sentence parsing already exist there as examples.
- **Without an AI key:** search, saved foods, barcode and manual add still work.
- **Voice on iPhone:** Lift is opened from the Home Screen icon, where the browser's speech recognition may not work ([WebKit report](https://bugs.webkit.org/show_bug.cgi?id=225298)). Plan to record audio and transcribe it, which probably needs a small paid service. Test on a real iPhone first.
- **Barcode on iPhone:** check which scanning library works in the Home Screen app before choosing one.
- **Data:** new Dexie tables and Supabase migrations for logged meals, their ingredients, the user's foods and the food goals. Store grams and a copy of the nutrient values with each logged food, so later database changes do not alter history.
- **Existing "Caloric intake" measurement:** keep it. Decide whether food logs should fill it in.
- **Risky work under CLAUDE.md:** the migrations, sync and AI routes. Do each alone.

## Suggested order

1. Food database import and lookup, the maths, and the data tables, with unit tests.
2. Food tab, typed logging, Food database, edit ingredient, manual add, saved dishes, goals, supplements, vitamins and minerals.
3. Photo, Check and log, Fix it.
4. Progress and choosing what to track.
5. Barcode.
6. Diet preferences, reminders and food suggestions.

## Still to decide

- Confirm the Australian database licence terms for Release 3, and what Open Food Facts' licence requires, before importing.
