-- On-time hourly reminder job, and one send per notification.
-- Additive only; safe to run twice.
--
-- 1. push_sends
--    One row per notification the reminder job (lib/push/reminderJob.ts) has
--    sent: the job inserts the row before sending and skips when it is already
--    there, so two schedulers or two runs never send the same one twice.
--    Server only: no access for signed-in users.
-- 2. An hourly pg_cron job, "lift-reminders", that POSTs to
--    <app>/api/cron/reminders through pg_net. GitHub Actions
--    (.github/workflows/reminders.yml) starts its hourly schedule hours late,
--    and the job only sends what fell due in the past hour.
--    - The app address and the secret are read from Supabase Vault, under the
--      names lift_app_url and lift_cron_secret (the same values as APP_URL on
--      GitHub and CRON_SECRET on Vercel). Never write them in a file. Until
--      both exist the job does nothing.
--    - POST on purpose: an app deployed before push_sends was used only accepts
--      GET, so it answers 405 and cannot send twice.
--    - GitHub's schedule stays on as a backup.
--
-- Where pg_cron or pg_net cannot be turned on, a notice says so and the rest is
-- still applied. Turn the extension on in the dashboard and run this file again.
--
-- To check it: select private.call_reminder_job();
-- then, a few seconds later:
--   select status_code, content, error_msg from net._http_response order by created desc limit 1;

create table if not exists public.push_sends (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.push_sends enable row level security;
revoke all on public.push_sends from anon, authenticated;
grant select, insert, delete on public.push_sends to service_role;

-- Not in the API's schemas, so only the database owner can call the function.
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.call_reminder_job() returns text
language plpgsql set search_path = '' as $$
declare
  app_url text;
  secret text;
begin
  if not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_net') then
    return 'not set up: pg_net is off';
  end if;
  if to_regclass('vault.decrypted_secrets') is null then
    return 'not set up: Vault is off';
  end if;
  select trim(decrypted_secret) into app_url from vault.decrypted_secrets where name = 'lift_app_url';
  select trim(decrypted_secret) into secret from vault.decrypted_secrets where name = 'lift_cron_secret';
  if coalesce(app_url, '') = '' or coalesce(secret, '') = '' then
    return 'not set up: add lift_app_url and lift_cron_secret to Vault';
  end if;
  perform net.http_post(
    url := rtrim(app_url, '/') || '/api/cron/reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 60000
  );
  return 'called';
end $$;

revoke all on function private.call_reminder_job() from public;

do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net is not available: %', sqlerrm;
end $$;

do $$
begin
  create extension if not exists pg_cron with schema pg_catalog;
  -- One minute past, so a clock a little behind never makes an 18:00 reminder miss its hour.
  -- The same name replaces the job, so running this again never adds a second one.
  perform cron.schedule('lift-reminders', '1 * * * *', 'select private.call_reminder_job()');
exception when others then
  raise notice 'pg_cron is not available: %', sqlerrm;
end $$;
