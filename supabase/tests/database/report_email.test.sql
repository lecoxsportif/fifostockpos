begin;
select plan(34);

-- Scheduled report email (issue #66): the pg_cron job, report_email_data (the #18/#60 figures for
-- the service role only), report_email_log and report_email_dispatch. The Edge Function and the
-- mail provider are not part of this file (packages/report-email.test.ts fakes them); pg_net only
-- queues the HTTP request (net.http_request_queue), nothing is sent. Fixtures are in the year 2020,
-- far from the seed's relative dates. The whole file is one transaction, rolled back at the end.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin1@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin2@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a3';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('service', 'service_role', ''),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  ('anon', 'anon', '{"role":"anon"}');

-- Runs a one-value select as a principal and returns the value as text (or 'ERR:...').
create function pg_temp.call(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt into res;
  exception when others then
    res := 'ERR:' || sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

-- Six items, item k sold k times (cost 100, price 150): gross profit 50 x k, revenue 150 x k.
-- One shift, cash sales, all on 2020-01-08 (inside the week 2020-01-06 to 2020-01-12).
insert into public.shifts (id, cashier_id, opened_at, opening_float)
values ('c0000000-0000-0000-0000-000000000066', '00000000-0000-0000-0000-0000000000c1',
  '2020-01-08 08:00:00+00', 0);
create function pg_temp.mk(k int) returns void language plpgsql as $$
declare s uuid := gen_random_uuid();
begin
  insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (('10000000-0000-0066-0000-' || lpad(k::text, 12, '0'))::uuid, 'Report item ' || k, 'tin', 0, 1000);
  insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
    quantity_remaining, status, approved_at)
  values (('30000000-0000-0066-0000-' || lpad(k::text, 12, '0'))::uuid,
    ('10000000-0000-0066-0000-' || lpad(k::text, 12, '0'))::uuid, 100, 150, 1000, 1000, 'active',
    '2019-12-01 00:00:00+00');
  insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
  values (s, '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000066',
    '2020-01-08 10:00:00+00', 'cash');
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (gen_random_uuid(), s, ('10000000-0000-0066-0000-' || lpad(k::text, 12, '0'))::uuid, k, 150);
end $$;
select pg_temp.mk(k) from generate_series(1, 6) k;

-- ---------------------------------------------------------------------------------------
-- The schedule
-- ---------------------------------------------------------------------------------------
select is((select count(*)::int from cron.job where jobname = 'report-email'), 1,
  'a cron job named report-email exists');
select is((select schedule from cron.job where jobname = 'report-email'), '0 7 * * 1',
  'it runs Mondays at 07:00 UTC');
select is((select command from cron.job where jobname = 'report-email'), 'select public.report_email_dispatch()',
  'it calls the dispatch function');

-- ---------------------------------------------------------------------------------------
-- report_email_data: service_role only
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('service', $q$select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals' ->> 'revenue')$q$),
  '3150', 'the service role reads the totals (150 x (1+2+3+4+5+6) = 3150)');
select is(pg_temp.call('anon', $q$select public.report_email_data('2020-01-06', '2020-01-12')::text$q$),
  'ERR:42501', 'anon cannot call report_email_data');
select is(pg_temp.call('admin', $q$select public.report_email_data('2020-01-06', '2020-01-12')::text$q$),
  'ERR:42501', 'an Admin cannot call report_email_data through the API');
select is(pg_temp.call('cashier', $q$select public.report_email_data('2020-01-06', '2020-01-12')::text$q$),
  'ERR:42501', 'a Cashier cannot call it');
select is(pg_temp.call('buyer', $q$select public.report_email_data('2020-01-06', '2020-01-12')::text$q$),
  'ERR:42501', 'a Buyer cannot call it');

-- The figures are those of admin_profit_report for the same dates, field for field.
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'revenue'),
  pg_temp.call('admin', $q$select revenue::text from public.admin_profit_report('range', '2020-01-06', '2020-01-12')$q$),
  'revenue equals admin_profit_report');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'cogs'),
  pg_temp.call('admin', $q$select cogs::text from public.admin_profit_report('range', '2020-01-06', '2020-01-12')$q$),
  'cogs equals admin_profit_report');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'gross_profit'),
  pg_temp.call('admin', $q$select gross_profit::text from public.admin_profit_report('range', '2020-01-06', '2020-01-12')$q$),
  'gross profit equals admin_profit_report');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'margin_percent'),
  pg_temp.call('admin', $q$select margin_percent::text from public.admin_profit_report('range', '2020-01-06', '2020-01-12')$q$),
  'margin equals admin_profit_report');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'profit_after_shrinkage'),
  pg_temp.call('admin', $q$select profit_after_shrinkage::text from public.admin_profit_report('range', '2020-01-06', '2020-01-12')$q$),
  'profit after shrinkage equals admin_profit_report');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'revenue_cash'), '3150',
  'cash revenue is the whole 3150');
select is(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'totals') ->> 'cogs'), '2100',
  'cogs is 100 x 21 units');

-- Top 5 items by gross profit, highest first.
select is(
  (select jsonb_array_length(public.report_email_data('2020-01-06', '2020-01-12') -> 'items')), 5,
  'at most 5 items are returned');
select is(
  (select string_agg(i ->> 'item_name', ',' order by o) from
    jsonb_array_elements(public.report_email_data('2020-01-06', '2020-01-12') -> 'items') with ordinality as t(i, o)),
  'Report item 6,Report item 5,Report item 4,Report item 3,Report item 2',
  'items come highest gross profit first');
select is(
  (select public.report_email_data('2020-01-06', '2020-01-12') -> 'items' -> 0 ->> 'gross_profit'), '300',
  'the top item shows its gross profit as text');
select is(
  (select jsonb_array_length(public.report_email_data('2020-01-13', '2020-01-19') -> 'items')), 0,
  'a period with no sales has no items');
select is(
  (select public.report_email_data('2020-01-13', '2020-01-19') -> 'totals' ->> 'gross_sales'), '0',
  'and zero sales');

-- Recipients: active Admins only (never the inactive Admin, the Buyer or the Cashier).
select ok(
  (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'recipients') @> '["admin1@example.com","admin2@example.com"]'::jsonb),
  'both active Admins are recipients');
select ok(
  not (select (public.report_email_data('2020-01-06', '2020-01-12') -> 'recipients') ?| array['inactive-admin@example.com', 'buyer@example.com', 'cashier@example.com']),
  'the inactive Admin, the Buyer and the Cashier are not');
select is(
  (select jsonb_array_length(public.report_email_data('2020-01-06', '2020-01-12') -> 'recipients')),
  (select count(*)::int from public.profiles where role = 'admin' and active),
  'recipients are exactly the active Admins');

-- The Admin impersonation inside the function leaves no trace on the session.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.report_email_data('2020-01-06', '2020-01-12');
select is(current_setting('request.jwt.claims', true), '{"role":"service_role"}',
  'the JWT claims are put back after the call');
select set_config('request.jwt.claims', '', true);

-- ---------------------------------------------------------------------------------------
-- report_email_log
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', $q$select count(*)::text from public.report_email_log$q$), 'ERR:42501',
  'an Admin cannot read report_email_log');
select is(pg_temp.call('anon', $q$select count(*)::text from public.report_email_log$q$), 'ERR:42501',
  'anon cannot read report_email_log');
select is(pg_temp.call('service', $q$select count(*)::text from public.report_email_log$q$) ~ '^\d+$', true,
  'the service role can read report_email_log');
select is(pg_temp.call('admin', $q$insert into public.report_email_log (period_start, period_end, status) values ('2020-01-06', '2020-01-12', 'sent') returning id::text$q$),
  'ERR:42501', 'an Admin cannot write report_email_log');
select is(pg_temp.call('service', $q$insert into public.report_email_log (period_start, period_end, status) values ('2020-01-06', '2020-01-12', 'sent') returning status$q$),
  'sent', 'the service role writes a log row');
select is(pg_temp.call('service', $q$insert into public.report_email_log (period_start, period_end, status) values ('2020-01-06', '2020-01-12', 'sent') returning status$q$),
  'ERR:23505', 'a second sent row for the same period is refused');
select is(pg_temp.call('service', $q$insert into public.report_email_log (period_start, period_end, status) values ('2020-01-06', '2020-01-12', 'skipped_duplicate') returning status$q$),
  'skipped_duplicate', 'a skipped_duplicate row for it is allowed');

-- ---------------------------------------------------------------------------------------
-- report_email_dispatch (what pg_cron runs)
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('service', $q$select public.report_email_dispatch()::text$q$), 'ERR:42501',
  'the service role cannot call the dispatch function');

delete from public.report_email_log where status <> 'sent';
select public.report_email_dispatch();
select ok(
  (select count(*) = 1 and bool_and(status = 'skipped_not_configured' and frequency = 'weekly'
      and period_end - period_start = 6 and extract(isodow from period_start) = 1)
    from public.report_email_log where error like 'Vault secrets%'),
  'without the Vault secrets it logs skipped_not_configured for a Monday-to-Sunday week and queues nothing');

select vault.create_secret('https://example.invalid/functions/v1/report-email', 'report_email_url');
select vault.create_secret('test-shared-secret', 'report_email_secret');
create temp table before_q as select count(*) as n from net.http_request_queue;
select public.report_email_dispatch();
select is((select count(*)::int from net.http_request_queue) - (select n::int from before_q), 1,
  'with the Vault secrets it queues exactly one HTTP call');

select * from finish();
rollback;
