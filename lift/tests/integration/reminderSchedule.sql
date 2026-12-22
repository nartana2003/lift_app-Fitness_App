-- Run by pushSends.itest.ts against the local database. It stops at the first thing that is wrong, and ends with
-- an error of its own when all is well: that undoes the test secrets and the queued request, so nothing is ever called.
do $$
declare
  result text;
  jobs int;
  request record;
begin
  select count(*) into jobs from cron.job
    where jobname = 'lift-reminders' and schedule = '1 * * * *' and command = 'select private.call_reminder_job()' and active;
  if jobs <> 1 then raise exception 'expected 1 lift-reminders job, found %', jobs; end if;

  result := private.call_reminder_job();
  if result not like 'not set up: add %' then raise exception 'without secrets: %', result; end if;
  perform vault.create_secret('https://lift.example.test/', 'lift_app_url');
  result := private.call_reminder_job();
  if result not like 'not set up: add %' then raise exception 'with only the address: %', result; end if;
  if exists (select 1 from net.http_request_queue where url like 'https://lift.example.test%') then
    raise exception 'a request was queued without the secret';
  end if;

  perform vault.create_secret('it-secret', 'lift_cron_secret');
  result := private.call_reminder_job();
  if result <> 'called' then raise exception 'with both secrets: %', result; end if;
  select method::text as method, url, headers into strict request
    from net.http_request_queue where url like 'https://lift.example.test%';
  if request.method <> 'POST' or request.url <> 'https://lift.example.test/api/cron/reminders'
    or request.headers ->> 'Authorization' <> 'Bearer it-secret' then
    raise exception 'wrong request: % %', request.method, request.url;
  end if;

  raise exception 'all checks passed';
end $$;
