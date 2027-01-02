-- The AI's first guess of a meal logged from a photo or by words
-- (lib/food/log.ts), kept next to what the user saved so the two can be
-- compared. It never changes after the meal is logged.
--
-- - An object with "ingredients" (the same shape as meals.ingredients) and
--   "missing" (the name and grams of foods that matched nothing).
-- - null: the meal was logged another way, or before this migration.
-- - The size check leaves room for the largest guess the client sends
--   (mealFromRemote in lib/offline/remote.ts).
--
-- Additive: a client deployed before this migration keeps its meals queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts). An
-- older client leaves the column out, so its edits keep the stored guess.

alter table public.meals add column if not exists ai_guess jsonb
  check (ai_guess is null or (jsonb_typeof(ai_guess) = 'object' and pg_column_size(ai_guess) <= 393216));

-- So the API knows the column at once.
notify pgrst, 'reload schema';
