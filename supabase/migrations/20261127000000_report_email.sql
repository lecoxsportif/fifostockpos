-- Scheduled email of the weekly profit report (issue #66).
-- A pg_cron job (name report-email, Monday 07:00 UTC) calls report_email_dispatch(), which hands
-- the call to the Edge Function report-email through pg_net, using the Vault secrets
-- report_email_url and report_email_secret (the same model as #61). The function reads the
-- figures through report_email_data(), sends one plain-text message per active Admin and writes
-- one row to report_email_log per attempt.
--
-- Until the owner creates the Vault secrets (_docs/report-email.md) the dispatch function writes
-- a skipped_not_configured row itself and nothing is called or sent.
--
-- Nothing here holds a secret, an address or a figure in a log row: the error text names causes
-- (HTTP status codes), never an address, a key or a money value.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------------------------
-- The log: one row per attempt
-- ---------------------------------------------------------------------------------------
create table public.report_email_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  frequency text not null default 'weekly',
  period_start date not null,
  period_end date not null,
  status text not null,
  recipients integer not null default 0,
  sent integer not null default 0,
  failed integer not null default 0,
  error text,
  constraint report_email_log_frequency check (frequency in ('weekly', 'daily')),
  constraint report_email_log_status check (status in (
    'sent', 'failed', 'skipped_not_configured', 'skipped_duplicate', 'skipped_no_recipients')),
  constraint report_email_log_period check (period_end >= period_start)
);
-- A period is sent once: a second `sent` row for it is refused, even by a racing retry.
create unique index report_email_log_sent_once
  on public.report_email_log (period_start, period_end) where status = 'sent';

alter table public.report_email_log enable row level security;
revoke all on table public.report_email_log from public, anon, authenticated;
grant select, insert on table public.report_email_log to service_role;

-- ---------------------------------------------------------------------------------------
-- The figures: the #18/#60 report logic, read for the service role
-- ---------------------------------------------------------------------------------------
-- admin_profit_report and admin_profit_report_items check current_app_role() through auth.uid(),
-- so a service-key call is refused. Rather than copy the profit rules, this function runs both
-- as an active Admin for the duration of the call (the JWT claims are set for the transaction
-- and put back before returning) and returns their rows as text values, so a number is never
-- turned into a float on the way. Only service_role may call it.
--
-- Result: { "recipients": [email or null, ...], "totals": {...range row...} or null,
--           "items": [top 5 by gross profit, ties in report order] }
-- recipients are the active Admins (address from auth.users); totals is null when there is no
-- active Admin to run the report as (then there is no recipient either).
create function public.report_email_data(start_date date, end_date date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid;
  v_prev text := current_setting('request.jwt.claims', true);
  v_recipients jsonb;
  v_totals jsonb;
  v_items jsonb;
begin
  select coalesce(jsonb_agg(u.email order by p.id), '[]'::jsonb) into v_recipients
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.role = 'admin' and p.active;

  select p.id into v_admin from public.profiles p
  where p.role = 'admin' and p.active order by p.id limit 1;
  if v_admin is null then
    return jsonb_build_object('recipients', '[]'::jsonb, 'totals', null, 'items', '[]'::jsonb);
  end if;

  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  select (select jsonb_object_agg(e.k, e.v #>> '{}') from jsonb_each(to_jsonb(r)) as e(k, v))
    into v_totals
  from public.admin_profit_report('range', start_date, end_date) r;

  select coalesce(jsonb_agg(
      (select jsonb_object_agg(e.k, e.v #>> '{}')
         from jsonb_each(to_jsonb(t) - 'rn') as e(k, v))
      order by t.gross_profit desc, t.rn), '[]'::jsonb)
    into v_items
  from (
    select * from (
      select i.*, row_number() over () as rn
      from public.admin_profit_report_items(start_date, end_date) i
    ) n
    where n.quantity_sold <> 0 or n.revenue <> 0 or n.cogs <> 0
    order by n.gross_profit desc, n.rn
    limit 5
  ) t;

  perform set_config('request.jwt.claims', coalesce(v_prev, ''), true);
  return jsonb_build_object('recipients', v_recipients, 'totals', v_totals, 'items', v_items);
exception when others then
  perform set_config('request.jwt.claims', coalesce(v_prev, ''), true);
  raise;
end;
$$;

revoke all on function public.report_email_data(date, date) from public, anon, authenticated;
grant execute on function public.report_email_data(date, date) to service_role;

-- ---------------------------------------------------------------------------------------
-- Dispatch (run by pg_cron): queue the HTTP call to the Edge Function through pg_net
-- ---------------------------------------------------------------------------------------
create function public.report_email_dispatch()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_end date := (now() at time zone 'UTC')::date - extract(isodow from (now() at time zone 'UTC'))::int;
begin
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'report_email_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'report_email_secret';
  if v_url is null or v_secret is null then
    -- The last full Monday-to-Sunday week, as the function would compute it.
    insert into public.report_email_log (frequency, period_start, period_end, status, error)
    values ('weekly', v_end - 6, v_end, 'skipped_not_configured',
      'Vault secrets report_email_url and report_email_secret are not set');
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 30000);
exception when others then
  insert into public.report_email_log (frequency, period_start, period_end, status, error)
  values ('weekly', v_end - 6, v_end, 'failed', 'dispatch failed (' || sqlstate || ')');
end;
$$;

revoke all on function public.report_email_dispatch() from public, anon, authenticated, service_role;

-- Monday 07:00 UTC (Ghana is UTC+0). Re-running the migration replaces the job of this name.
select cron.schedule('report-email', '0 7 * * 1', 'select public.report_email_dispatch()');
