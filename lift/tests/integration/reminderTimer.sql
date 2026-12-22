-- Run by reminderTimer.itest.ts. Fails if the timer from migration 0011 is
-- missing or sends the wrong request. Everything it adds is rolled back, so no
-- request leaves the database.
do $$
declare
  call text;
begin
  select command into call from cron.job where jobname = 'lift-reminders' and schedule = '*/5 * * * *' and active;
  if call is null then raise exception 'lift-reminders is not scheduled every 5 minutes'; end if;
  if not exists (select from cron.job where jobname = 'lift-reminders-tidy' and active) then
    raise exception 'lift-reminders-tidy is not scheduled';
  end if;

  begin
    execute call;
    if exists (select from net.http_request_queue where url like '%/api/cron/reminders') then
      raise exception 'a request was made without the Vault secrets';
    end if;

    perform vault.create_secret('https://app.example.test/', 'app_url');
    perform vault.create_secret('it-secret', 'cron_secret');
    execute call;
    if not exists (
      select from net.http_request_queue
      where url = 'https://app.example.test/api/cron/reminders'
        and headers ->> 'Authorization' = 'Bearer it-secret'
        and timeout_milliseconds = 30000
    ) then
      raise exception 'the request is missing or wrong';
    end if;
    raise exception 'undo' using errcode = 'LF001';
  exception when sqlstate 'LF001' then null;
  end;
end $$;
