-- exercise_renames: the user's own name for an exercise (lib/renames.ts).
--
-- One row per user and exercise id, synced through the outbox
-- (lib/offline/sync.ts) and pulled by pullTables.
-- - exercise_id is a catalogue id or a custom exercise id ("custom-..."). There
--   is no foreign key on purpose: a custom exercise may not have reached the
--   server yet, and the shared exercises table only shows a user their own rows.
-- - name null means "reset to the original name". The row stays as a
--   tombstone, so the reset reaches the user's other devices and an older
--   rename can never come back.
-- - updated_at is the time of the change on the device that made it (sent by
--   the client). When two devices rename the same exercise, the later change
--   wins: the trigger ignores an upsert that is not newer than the stored row,
--   whatever order the devices upload in. On a tie the stored row stays, and
--   a pulling client also takes the server row on a tie, so all converge.
--   Renames copied from the old local store are stamped 1970-01-01, so any
--   real change on any device beats them.
--
-- Additive: a client deployed before this migration keeps its renames queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts).

create table public.exercise_renames (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  exercise_id text not null check (exercise_id <> ''),
  name text,
  updated_at timestamptz not null default now(),
  primary key (user_id, exercise_id)
);

create or replace function public.exercise_renames_keep_later() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end $$;

create trigger exercise_renames_keep_later
  before update on public.exercise_renames
  for each row execute function public.exercise_renames_keep_later();

-- New tables are not exposed to the API roles automatically on hosted projects.
grant select, insert, update, delete on public.exercise_renames to authenticated, service_role;

alter table public.exercise_renames enable row level security;
create policy "own rows" on public.exercise_renames for all using (user_id = auth.uid()) with check (user_id = auth.uid());
