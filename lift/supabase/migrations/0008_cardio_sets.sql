-- Cardio logging (lib/cardio.ts): time and distance on sets, and cardio records.
--
-- - sets.duration_sec (whole seconds) and sets.distance_km (km) are set only on
--   cardio sets, whose reps and weight stay 0. Both null on strength sets.
--   The client caps them at 23:59:59 and 1000 km; the checks keep a row sane
--   whatever is sent.
-- - personal_records.type gains the cardio records: duration (value in
--   seconds), distance (km) and pace (seconds per km, efforts of 1 km or more).
--   Their reps and weight are null.
--
-- Apply this migration BEFORE deploying the client that logs cardio. Until it
-- is applied, a cardio set or cardio record upload is rejected (unknown column
-- or type check) and waits in the device's dead-letter list for a retry.
--
-- Additive: strength uploads never name the new columns, so a client deployed
-- before this migration keeps working, and pull falls back to the old columns
-- on a server without them (lib/offline/sync.ts).

alter table public.sets add column if not exists duration_sec int
  check (duration_sec is null or duration_sec between 0 and 86400);
alter table public.sets add column if not exists distance_km numeric
  check (distance_km is null or (distance_km >= 0 and distance_km <= 1000));

alter table public.personal_records drop constraint if exists personal_records_type_check;
alter table public.personal_records add constraint personal_records_type_check
  check (type in ('weight','reps','e1rm','volume','duration','distance','pace'));
