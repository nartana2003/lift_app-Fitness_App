-- AI cost tracking (lib/ai/usage.ts): one row per Claude call with its token
-- counts, and a view that turns them into US dollars per feature per month.
-- No prompts, answers or other content. Server-only: not in Dexie or the
-- outbox, and no access for signed-in or signed-out users.
--
-- Additive: until this is applied the AI features work as before, but no usage
-- is saved. Apply it before the deploy.

create table public.ai_calls (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Null for cron jobs. Deleting an account keeps the cost without the user.
  user_id uuid references auth.users(id) on delete set null,
  feature text not null,
  -- The model that answered: the refusal fallback can change it. Null, like the
  -- token counts, when no answer came back.
  model text,
  -- 'ok' or the failure reason.
  outcome text not null,
  input_tokens int,
  output_tokens int,
  cache_write_tokens int,
  cache_read_tokens int,
  web_searches int,
  duration_ms int not null
);
create index ai_calls_user_idx on public.ai_calls (user_id);

-- RLS with no policies: only the service role (which bypasses RLS) gets in.
alter table public.ai_calls enable row level security;
revoke all on public.ai_calls from anon, authenticated;
grant select, insert on public.ai_calls to service_role;

-- US dollars per million tokens, from the Claude pricing page on 2026-12-29.
-- cache_write is the 5-minute price, the only cache the app uses. Web search is
-- 10 dollars per 1,000 searches. A new price also applies to older months.
--
-- An estimate: a refusal is counted at full price although some are not billed,
-- and when the fallback model answers, the first model's attempt is not counted.
create view public.ai_cost_by_month with (security_invoker = true) as
with prices (model, input, cache_write, cache_read, output) as (
  values
    ('claude-sonnet-5-6', 2.00, 2.50, 0.10, 10.00),
    ('claude-sonnet-5-5', 2.00, 2.50, 0.10, 10.00),
    ('claude-sonnet-5', 2.00, 2.50, 0.20, 10.00),
    ('claude-sonnet-4-6', 3.00, 3.75, 0.30, 15.00),
    ('claude-opus-5-6', 4.00, 5.00, 0.20, 20.00),
    ('claude-opus-5-5', 4.00, 5.00, 0.20, 20.00),
    ('claude-opus-5', 5.00, 6.25, 0.50, 25.00),
    ('claude-opus-4-8', 5.00, 6.25, 0.50, 25.00)
),
calls as (
  select
    c.*,
    c.model is not null and p.model is null as unpriced,
    -- Null for a model without a price. No answer means no tokens to pay for.
    case when c.model is null then 0 else
      (c.input_tokens * p.input + c.cache_write_tokens * p.cache_write
        + c.cache_read_tokens * p.cache_read + c.output_tokens * p.output) / 1000000
        + c.web_searches * 0.01
    end as cost
  from public.ai_calls c
  left join prices p on p.model = c.model
)
select
  date_trunc('month', created_at at time zone 'UTC')::date as month,
  feature,
  count(*) as calls,
  count(*) filter (where outcome <> 'ok') as failed_calls,
  sum(input_tokens) as input_tokens,
  sum(output_tokens) as output_tokens,
  sum(cache_write_tokens) as cache_write_tokens,
  sum(cache_read_tokens) as cache_read_tokens,
  sum(web_searches) as web_searches,
  -- Priced calls only. Null, not zero, when every answered call is unpriced.
  case when bool_or(unpriced) and not bool_or(model is not null and not unpriced) then null
    else round(sum(cost), 4) end as cost_usd,
  count(*) filter (where unpriced) as unpriced_calls,
  string_agg(distinct model, ', ') filter (where unpriced) as unpriced_models
from calls
group by 1, 2;

-- Supabase grants new views to the API roles by default.
revoke all on public.ai_cost_by_month from anon, authenticated;
grant select on public.ai_cost_by_month to service_role;
