-- catch_up_weeks: the week's Catch up plan (lib/catchUpWeek.ts).
--
-- One row per user and week, synced through the outbox (lib/offline/sync.ts)
-- and pulled by pullTables, with the same rules as exercise_renames (0006).
-- - week is the first day of the week (the user's week start setting).
-- - data holds the saved suggestions, the swaps, what was added on each day
--   (with the routine each "+ catch up" copy came from) and the parts already
--   added. The client cleans it before sending and after pulling
--   (cleanCatchUpData in lib/offline/remote.ts); the checks keep a row sane
--   whatever is sent.
-- - updated_at is the time of the change on the device that made it. The
--   later change wins: the trigger ignores an upsert that is not newer than
--   the stored row. On a tie the stored row stays, and a pulling client also
--   takes the server row on a tie, so all devices converge. Weeks moved in
--   from the old browser-only store are stamped 1970-01-01, so any real change
--   on any device beats them.
-- - Rows are never deleted by the app; deleting the account removes them
--   (on delete cascade).
--
-- Additive: a client deployed before this migration keeps its weeks queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts).

create table public.catch_up_weeks (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  week date not null,
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 65536),
  updated_at timestamptz not null default now(),
  primary key (user_id, week)
);

create or replace function public.catch_up_weeks_keep_later() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end $$;

create trigger catch_up_weeks_keep_later
  before update on public.catch_up_weeks
  for each row execute function public.catch_up_weeks_keep_later();

-- New tables are not exposed to the API roles automatically on hosted projects.
grant select, insert, update, delete on public.catch_up_weeks to authenticated, service_role;

alter table public.catch_up_weeks enable row level security;
create policy "own rows" on public.catch_up_weeks for all using (user_id = auth.uid()) with check (user_id = auth.uid());
