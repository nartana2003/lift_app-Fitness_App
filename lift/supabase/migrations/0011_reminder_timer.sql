-- Reminder timer: calls GET <app>/api/cron/reminders every 5 minutes
-- (lib/push/reminderJob.ts) with pg_cron and pg_net. Safe to run twice.
--
-- 1. reminder_sends: one row per reminder sent, so a reminder that stays due
--    for the job's 60-minute window goes out once. Server-only: not in Dexie
--    or the outbox, and no access for signed-in or signed-out users.
-- 2. lift-reminders: the 5-minute call. The app address and CRON_SECRET are
--    read from Supabase Vault at run time ('app_url' and 'cron_secret', see
--    the README). Until both exist it makes no request.
-- 3. lift-reminders-tidy: daily, drops rows older than 7 days.
--
-- Deploy the app version that writes reminder_sends BEFORE adding the two
-- Vault secrets: an older version would send each reminder on every call.

create table if not exists public.reminder_sends (
  user_id uuid not null references auth.users(id) on delete cascade,
  due_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, due_at)
);

-- RLS with no policies: only the service role (which bypasses RLS) gets in.
alter table public.reminder_sends enable row level security;
revoke all on public.reminder_sends from anon, authenticated;
grant select, insert, delete on public.reminder_sends to service_role;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- cron.schedule with a name replaces the job of that name.
-- The timeout covers a cold start of the app (the pg_net default is a few seconds).
select cron.schedule('lift-reminders', '*/5 * * * *', $job$
  select net.http_get(
    url := rtrim(app.decrypted_secret, '/') || '/api/cron/reminders',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 30000
  )
  from vault.decrypted_secrets app
  join vault.decrypted_secrets secret on secret.name = 'cron_secret'
  where app.name = 'app_url'
$job$);

select cron.schedule('lift-reminders-tidy', '17 3 * * *', $job$
  delete from public.reminder_sends where sent_at < now() - interval '7 days';
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$job$);
