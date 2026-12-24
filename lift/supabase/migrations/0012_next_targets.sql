-- next_targets: the start of a lift's next workout, set with Use on a
-- summary's Stalled lifts (lib/nextTarget.ts).
--
-- One row per user and exercise id, synced through the outbox
-- (lib/offline/sync.ts) and pulled by pullTables, with the same rules as
-- exercise_renames (0006).
-- - exercise_id is a catalogue id or a custom exercise id, with no foreign key
--   (as in 0006).
-- - target holds the suggestion as it was shown and when Use was tapped
--   (sets, reps, weight, reason, set_at). null means cleared: Undo, or a
--   workout logged the lift. The row stays, so the clear reaches the user's
--   other devices and an older target can never come back. The client checks
--   it before sending and after pulling (cleanNextTarget in
--   lib/offline/remote.ts); the check keeps a row sane whatever is sent.
-- - updated_at is the time of the change on the device that made it. The
--   later change wins: the trigger ignores an upsert that is not newer than
--   the stored row. On a tie the stored row stays, and a pulling client also
--   takes the server row on a tie, so all devices converge.
-- - Rows are never deleted by the app; deleting the account removes them
--   (on delete cascade).
--
-- Additive: a client deployed before this migration keeps its targets queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts).

create table public.next_targets (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  exercise_id text not null check (exercise_id <> ''),
  target jsonb
    check (target is null or (jsonb_typeof(target) = 'object' and pg_column_size(target) <= 8192)),
  updated_at timestamptz not null default now(),
  primary key (user_id, exercise_id)
);

create or replace function public.next_targets_keep_later() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end $$;

create trigger next_targets_keep_later
  before update on public.next_targets
  for each row execute function public.next_targets_keep_later();

-- New tables are not exposed to the API roles automatically on hosted projects.
grant select, insert, update, delete on public.next_targets to authenticated, service_role;

alter table public.next_targets enable row level security;
create policy "own rows" on public.next_targets for all using (user_id = auth.uid()) with check (user_id = auth.uid());
