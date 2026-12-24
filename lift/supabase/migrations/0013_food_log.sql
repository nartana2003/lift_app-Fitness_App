-- Food logging: meals, the user's own foods and the food settings
-- (lib/food/log.ts), synced through the outbox (lib/offline/sync.ts) and
-- pulled by pullFood, with the same rules as next_targets (0012).
--
-- - meals: one row per logged meal, its ingredients inside the row. Each
--   ingredient holds food_id, name, grams, unit, amount, rough and per100, a
--   copy of the values per 100 g, so a later food database never changes
--   history. A nutrient that was not listed is left out, never zero.
-- - foods: manual foods, saved foods and home-cooked dishes. A row has either
--   ingredients (a dish with the serves it makes, or a saved food or meal) or
--   its own values per 100 g. units is grams per household measure.
-- - food_settings: one row per user.
-- - updated_at is the time of the change on the device that made it. The
--   later change wins: the trigger ignores an upsert that is not newer than
--   the stored row.
-- - The app never deletes a meal or a food: deleted_at marks it, so the delete
--   reaches the user's other devices and an older copy cannot bring it back.
--   Deleting the account removes the rows (on delete cascade).
-- - The primary key includes the user, so a backup restored into another
--   account never clashes with the first account's rows.
-- - The checks match the caps the client applies before sending (the food log
--   part of lib/offline/remote.ts).
--
-- Additive: a client deployed before this migration keeps its food rows queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts).

create table public.meals (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  id uuid not null,
  -- The day it counts for, in the user's own time zone.
  date date not null,
  eaten_at timestamptz not null,
  name text not null check (char_length(name) between 1 and 200),
  serves numeric not null check (serves > 0 and serves <= 100),
  source text not null check (source in ('search', 'saved', 'manual', 'text', 'photo', 'barcode')),
  -- Private storage path, inside the user's own folder. Photo storage itself comes later.
  photo_path text check (char_length(photo_path) <= 300 and photo_path like (user_id::text || '/%')),
  ingredients jsonb not null default '[]'
    check (case when jsonb_typeof(ingredients) = 'array' then jsonb_array_length(ingredients) <= 100 and pg_column_size(ingredients) <= 262144 else false end),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (user_id, id)
);

create table public.foods (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  id uuid not null,
  kind text not null check (kind in ('manual', 'saved', 'dish')),
  name text not null check (char_length(name) between 1 and 200),
  -- How many serves the ingredients make.
  serves numeric check (serves > 0 and serves <= 100),
  ingredients jsonb
    check (ingredients is null or case when jsonb_typeof(ingredients) = 'array' then jsonb_array_length(ingredients) <= 100 and pg_column_size(ingredients) <= 262144 else false end),
  per100 jsonb check (per100 is null or (jsonb_typeof(per100) = 'object' and pg_column_size(per100) <= 4096)),
  units jsonb check (units is null or (jsonb_typeof(units) = 'object' and pg_column_size(units) <= 8192)),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (user_id, id),
  check ((ingredients is null) <> (per100 is null)),
  check (kind <> 'dish' or (ingredients is not null and serves is not null))
);

create table public.food_settings (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  -- null: not asked yet.
  activity text check (activity in ('sedentary', 'light', 'moderate', 'very_active')),
  -- null: worked out by the app.
  kcal_goal numeric check (kcal_goal > 0 and kcal_goal <= 20000),
  protein_goal numeric check (protein_goal > 0 and protein_goal <= 1000),
  tracked text[] not null
    check (tracked <@ array['iron', 'b12', 'copper', 'zinc', 'calcium', 'magnesium', 'folate', 'vitaminC', 'iodine', 'selenium', 'vitaminA', 'potassium', 'omega3'] and cardinality(tracked) <= 13),
  -- The list as it is now.
  supplements jsonb not null default '[]'
    check (case when jsonb_typeof(supplements) = 'array' then jsonb_array_length(supplements) <= 30 and pg_column_size(supplements) <= 65536 else false end),
  -- What counted on which days (id, name, nutrients, from, until), so a change never alters past days.
  supplement_log jsonb not null default '[]'
    check (case when jsonb_typeof(supplement_log) = 'array' then jsonb_array_length(supplement_log) <= 500 and pg_column_size(supplement_log) <= 1048576 else false end),
  diet text not null default 'anything' check (diet in ('anything', 'vegetarian', 'vegan', 'pescatarian')),
  never_suggest text[] not null default '{}' check (cardinality(never_suggest) <= 100 and pg_column_size(never_suggest) <= 65536),
  updated_at timestamptz not null default now()
);

create or replace function public.food_log_keep_later() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end $$;

create trigger food_log_keep_later before update on public.meals
  for each row execute function public.food_log_keep_later();
create trigger food_log_keep_later before update on public.foods
  for each row execute function public.food_log_keep_later();
create trigger food_log_keep_later before update on public.food_settings
  for each row execute function public.food_log_keep_later();

-- New tables are not exposed to the API roles automatically on hosted projects.
grant select, insert, update, delete on public.meals, public.foods, public.food_settings to authenticated, service_role;

alter table public.meals enable row level security;
create policy "own rows" on public.meals for all using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table public.foods enable row level security;
create policy "own rows" on public.foods for all using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table public.food_settings enable row level security;
create policy "own rows" on public.food_settings for all using (user_id = auth.uid()) with check (user_id = auth.uid());
