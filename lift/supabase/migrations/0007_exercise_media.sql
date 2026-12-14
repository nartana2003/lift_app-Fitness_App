-- exercise_media: the user's own picture and video link for an exercise
-- (lib/exerciseMedia.ts), shown wherever the exercise picture shows.
--
-- One row per user and exercise id, synced through the outbox
-- (lib/offline/sync.ts) and pulled by pullTables, exactly like
-- exercise_renames (0006).
-- - exercise_id is a catalogue id or a custom exercise id ("custom-..."). No
--   foreign key, for the same reasons as exercise_renames.
-- - photo is a small image data URL shrunk on the device; thumbnail_url is the
--   cover fetched for the video link (https or a small data URL); video_url is
--   an http(s) link. The client checks each one; the length caps here keep a
--   row small whatever is sent.
-- - All three null means "removed": the row stays as a tombstone, so the
--   removal reaches the user's other devices and an older picture never
--   comes back.
-- - updated_at is the time of the change on the device that made it. The later
--   change wins: the trigger ignores an upsert that is not newer than the
--   stored row, whatever order the devices upload in.
--
-- Additive: a client deployed before this migration keeps its pictures queued
-- locally and keeps syncing everything else (see flushOnce in sync.ts).

create table public.exercise_media (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  exercise_id text not null check (exercise_id <> ''),
  photo text check (photo is null or length(photo) <= 300000),
  thumbnail_url text check (thumbnail_url is null or length(thumbnail_url) <= 300000),
  video_url text check (video_url is null or length(video_url) <= 2048),
  updated_at timestamptz not null default now(),
  primary key (user_id, exercise_id)
);

create or replace function public.exercise_media_keep_later() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end $$;

create trigger exercise_media_keep_later
  before update on public.exercise_media
  for each row execute function public.exercise_media_keep_later();

-- New tables are not exposed to the API roles automatically on hosted projects.
grant select, insert, update, delete on public.exercise_media to authenticated, service_role;

alter table public.exercise_media enable row level security;
create policy "own rows" on public.exercise_media for all using (user_id = auth.uid()) with check (user_id = auth.uid());
