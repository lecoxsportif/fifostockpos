begin;

-- The dev seed (#21, #127) holds sales dated relative to now(), which can fall inside the
-- date window asserted below. Remove its sales rows inside this transaction (rolled back at the
-- end). The tables are append-only (`enable always` delete triggers): disable the user triggers,
-- delete in foreign key order, then put every trigger back to its previous tgenabled state.
create temp table seed_trigger_state on commit drop as
  select c.oid::regclass as tbl, t.tgname, t.tgenabled
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where not t.tgisinternal and c.oid in (
    'public.refund_allocations'::regclass, 'public.refunds'::regclass,
    'public.sale_line_shortfalls'::regclass, 'public.sale_line_allocations'::regclass,
    'public.sale_lines'::regclass, 'public.sales'::regclass);
alter table public.refund_allocations disable trigger user;
alter table public.refunds disable trigger user;
alter table public.sale_line_shortfalls disable trigger user;
alter table public.sale_line_allocations disable trigger user;
alter table public.sale_lines disable trigger user;
alter table public.sales disable trigger user;
delete from public.refund_allocations where refund_id::text like '5eed%';
delete from public.refunds where id::text like '5eed%';
delete from public.sale_line_shortfalls where sale_line_id::text like '5eed%';
delete from public.sale_line_allocations where sale_line_id::text like '5eed%';
delete from public.sale_lines where id::text like '5eed%';
delete from public.sales where id::text like '5eed%';
do $$
declare r record;
begin
  for r in select * from seed_trigger_state loop
    execute format('alter table %s %s trigger %I', r.tbl,
      case r.tgenabled when 'D' then 'disable' when 'A' then 'enable always'
        when 'R' then 'enable replica' else 'enable' end, r.tgname);
  end loop;
end
$$;
select plan(184);

-- The security migration (#16) removes the PUBLIC execute default on new functions, so the
-- temporary helpers below must be granted back to be callable after `set local role`.
alter default privileges for role postgres grant execute on functions to public;

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
-- a1 admin, a2 inactive admin, b1 buyer, c1 cashier, c2 inactive cashier, d1 no role,
-- e1 no profile.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'inactive-cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com'),
  ('00000000-0000-0000-0000-0000000000e1', 'noprofile@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier', active = false where id = '00000000-0000-0000-0000-0000000000c2';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000e1';

-- Helpers (temporary, postgres only). Sets the caller: '' = service key (no user), 'anon'
-- = anonymous, 'nosub' = signed in without a sub, else a user id suffix.
create function pg_temp.who(u text) returns void language sql as $$
  select set_config('request.jwt.claims', case u when '' then '' when 'anon' then '{"role":"anon"}'
    when 'nosub' then '{"role":"authenticated"}'
    when 'svc' then '{"role":"service_role"}'
    else '{"sub":"00000000-0000-0000-0000-0000000000' || u || '","role":"authenticated"}' end, true) $$;
create function pg_temp.uid(c text) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || c)::uuid $$;
create function pg_temp.id(prefix text, n int) returns uuid language sql as $$
  select (prefix || '-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
-- Report cells of one bucket as text, trailing zeros trimmed: 'gross|refunds|revenue|cash|
-- card|mobile_money|cogs|profit|margin|oversold'.
create function pg_temp.p(per text, s date, e date, b date) returns text language sql as $$
  select concat_ws('|', trim_scale(r.gross_sales), trim_scale(r.refunds), trim_scale(r.revenue),
    trim_scale(r.revenue_cash), trim_scale(r.revenue_card), trim_scale(r.revenue_mobile_money),
    trim_scale(r.cogs), trim_scale(r.gross_profit), trim_scale(r.margin_percent), trim_scale(r.oversold_units))
  from public.admin_profit_report(per, s, e) r where r.period_start = b $$;
-- Shrinkage cells of one bucket: 'damaged|missing|found|other|shrinkage|profit_after_shrinkage'.
create function pg_temp.sh(per text, s date, e date, b date) returns text language sql as $$
  select concat_ws('|', trim_scale(r.shrinkage_damaged), trim_scale(r.shrinkage_missing), trim_scale(r.shrinkage_found),
    trim_scale(r.shrinkage_other), trim_scale(r.shrinkage), trim_scale(r.profit_after_shrinkage))
  from public.admin_profit_report(per, s, e) r where r.period_start = b $$;
-- The same six cells of one item row.
create function pg_temp.shi(s date, e date, nm text) returns text language sql as $$
  select concat_ws('|', trim_scale(r.shrinkage_damaged), trim_scale(r.shrinkage_missing), trim_scale(r.shrinkage_found),
    trim_scale(r.shrinkage_other), trim_scale(r.shrinkage), trim_scale(r.profit_after_shrinkage))
  from public.admin_profit_report_items(s, e) r where r.item_name = nm $$;
-- Item row as text: 'quantity|revenue|cogs|profit|margin|oversold'.
create function pg_temp.it(s date, e date, nm text) returns text language sql as $$
  select concat_ws('|', trim_scale(r.quantity_sold), trim_scale(r.revenue), trim_scale(r.cogs),
    trim_scale(r.gross_profit), trim_scale(r.margin_percent), trim_scale(r.oversold_units))
  from public.admin_profit_report_items(s, e) r where r.item_name = nm $$;
-- Margin of one range row.
create function pg_temp.m(s date, e date) returns numeric language sql as $$
  select r.margin_percent from public.admin_profit_report('range', s, e) r $$;
-- Item n named nm with one batch (cost c, price 2 x c, stock st; none when st = 0).
create function pg_temp.item(n int, nm text, c numeric, st int) returns void language plpgsql as $$
begin
  insert into public.items (id, name, unit) values (pg_temp.id('10000000', n), nm, 'kg');
  if st > 0 then
    insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
      quantity_remaining, status, approved_at)
    values (pg_temp.id('30000000', n), pg_temp.id('10000000', n), c, c * 2, st, st, 'active', '2026-01-01 00:00:00+00');
  end if;
end $$;
-- Sale n of one line of item i (quantity q at price p, paid by method m) at time dt.
create function pg_temp.sale(n int, i int, q numeric, p numeric, m text, dt text) returns void language sql as $$
  insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
  values (pg_temp.id('a1000000', n), pg_temp.uid('c1'), pg_temp.id('50000000', 1), dt::timestamptz, m::public.payment_method);
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.id('b1000000', n), pg_temp.id('a1000000', n), pg_temp.id('10000000', i), q, p) $$;
create function pg_temp.refund(r int, n int, q numeric, m text, dt text) returns void language sql as $$
  insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values (pg_temp.id('e1000000', r), pg_temp.id('b1000000', n), q, 'test', m::public.payment_method,
    pg_temp.uid('c1'), dt::timestamptz) $$;

insert into public.shifts (id, cashier_id, opened_at, opening_float)
values (pg_temp.id('50000000', 1), pg_temp.uid('c1'), '2026-10-01 08:00:00+00', 0);

-- ---------------------------------------------------------------------------------------
-- Worked example. Rice: B1 (cost 100, price 150, 10 units) approved before B2 (cost 120,
-- price 180, 10 units). Sugar: one batch (cost 90, 2 units), inactive when reported.
-- ---------------------------------------------------------------------------------------
insert into public.items (id, name, unit) values
  (pg_temp.id('10000000', 1), 'Rice', 'bag'),
  (pg_temp.id('10000000', 2), 'Sugar', 'kg');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
  quantity_remaining, status, approved_at) values
  (pg_temp.id('30000000', 1), pg_temp.id('10000000', 1), 100, 150, 10, 10, 'active', '2026-01-01 00:00:00+00'),
  (pg_temp.id('30000000', 2), pg_temp.id('10000000', 1), 120, 180, 10, 10, 'queued', '2026-01-02 00:00:00+00'),
  (pg_temp.id('30000000', 3), pg_temp.id('10000000', 2), 90, 200, 2, 2, 'active', '2026-01-01 00:00:00+00');
-- S1 cash: Rice x12 at 150 (10 from B1, 2 from B2). S2 card: Rice x3 at 180 (from B2).
-- S3 mobile_money: Sugar x5 at 200 (2 allocated, shortfall 3).
select pg_temp.sale(1, 1, 12, 150, 'cash', '2026-11-03 10:00:00+00');
select pg_temp.sale(2, 1, 3, 180, 'card', '2026-11-04 10:00:00+00');
select pg_temp.sale(3, 2, 5, 200, 'mobile_money', '2026-11-05 10:00:00+00');
-- R1 cash: 4 of S1's line (2 from B2, 2 from B1). R2 mobile_money: 4 of S3's line
-- (3 oversold, 1 from the batch).
select pg_temp.refund(1, 1, 4, 'cash', '2026-11-10 10:00:00+00');
select pg_temp.refund(2, 3, 4, 'mobile_money', '2026-11-12 10:00:00+00');
update public.items set active = false where id = pg_temp.id('10000000', 2);
-- Adjustments (#60): A1 damaged -2 on B1 (cost 100) on 11 Nov, A2 missing -1 on B2 (cost 120)
-- on 11 Nov, A3 found +1 on B1 on 12 Nov, A4 other -1 on B2 on 18 Nov.
insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by, created_at) values
  (pg_temp.id('ad000000', 1), pg_temp.id('30000000', 1), -2, 'damaged', 'a1', pg_temp.uid('a1'), '2026-11-11 09:00:00+00'),
  (pg_temp.id('ad000000', 2), pg_temp.id('30000000', 2), -1, 'missing', 'a2', pg_temp.uid('a1'), '2026-11-11 15:00:00+00'),
  (pg_temp.id('ad000000', 3), pg_temp.id('30000000', 1), 1, 'found', 'a3', pg_temp.uid('a1'), '2026-11-12 09:00:00+00'),
  (pg_temp.id('ad000000', 4), pg_temp.id('30000000', 2), -1, 'other', 'a4', pg_temp.uid('a1'), '2026-11-18 09:00:00+00');

select pg_temp.who('a1');

-- Schema and signatures
select has_function('public', 'admin_profit_report', array['text', 'date', 'date'], 'admin_profit_report exists');
select has_function('public', 'admin_profit_report_items', array['date', 'date'], 'admin_profit_report_items exists');
select is(pg_get_function_result('public.admin_profit_report(text,date,date)'::regprocedure),
  'TABLE(period_start date, period_end date, gross_sales numeric, refunds numeric, revenue numeric, revenue_cash numeric, revenue_card numeric, revenue_mobile_money numeric, cogs numeric, gross_profit numeric, margin_percent numeric, oversold_units numeric, shrinkage_damaged numeric, shrinkage_missing numeric, shrinkage_found numeric, shrinkage_other numeric, shrinkage numeric, profit_after_shrinkage numeric)',
  'admin_profit_report returns the specified columns in order');
select is(pg_get_function_result('public.admin_profit_report_items(date,date)'::regprocedure),
  'TABLE(item_id uuid, item_name text, item_unit text, item_active boolean, quantity_sold numeric, revenue numeric, cogs numeric, gross_profit numeric, margin_percent numeric, oversold_units numeric, shrinkage_damaged numeric, shrinkage_missing numeric, shrinkage_found numeric, shrinkage_other numeric, shrinkage numeric, profit_after_shrinkage numeric)',
  'admin_profit_report_items returns the specified columns in order');
select function_lang_is('public', 'admin_profit_report', array['text', 'date', 'date'], 'plpgsql', 'admin_profit_report is plpgsql');
select function_lang_is('public', 'admin_profit_report_items', array['date', 'date'], 'plpgsql', 'admin_profit_report_items is plpgsql');
select volatility_is('public', 'admin_profit_report', array['text', 'date', 'date'], 'stable', 'admin_profit_report is stable');
select volatility_is('public', 'admin_profit_report_items', array['date', 'date'], 'stable', 'admin_profit_report_items is stable');
select is_definer('public', 'admin_profit_report', array['text', 'date', 'date'], 'admin_profit_report is security definer');
select is_definer('public', 'admin_profit_report_items', array['date', 'date'], 'admin_profit_report_items is security definer');
select is((select proconfig from pg_proc where oid = 'public.admin_profit_report(text,date,date)'::regprocedure),
  array['search_path=""'], 'admin_profit_report has an empty search_path');
select is((select proconfig from pg_proc where oid = 'public.admin_profit_report_items(date,date)'::regprocedure),
  array['search_path=""'], 'admin_profit_report_items has an empty search_path');
select has_index('public', 'stock_adjustments', 'stock_adjustments_created_at_idx', 'created_at', 'stock_adjustments has an index on created_at');
select has_index('public', 'refunds', 'refunds_device_time_idx', 'device_time', 'refunds has an index on device_time');

-- Worked example: month and range
select is((select count(*) from public.admin_profit_report('month', '2026-11-01', '2026-11-30')), 1::bigint, 'month over November returns one row');
select is((select r.period_start || ' ' || r.period_end from public.admin_profit_report('month', '2026-11-01', '2026-11-30') r),
  '2026-11-01 2026-11-30', 'the month row spans the month');
select is(pg_temp.p('month', '2026-11-01', '2026-11-30', '2026-11-01'), '3340|1400|1940|1200|540|200|1250|690|35.6|0',
  'month: gross 3340, refunds 1400, revenue 1940 (1200 + 540 + 200), cogs 1250, profit 690, margin 35.6, oversold 0');
select is(pg_temp.p('range', '2026-11-01', '2026-11-30', '2026-11-01'), '3340|1400|1940|1200|540|200|1250|690|35.6|0',
  'range gives the same figures as the month');
select is((select r.period_end from public.admin_profit_report('range', '2026-11-01', '2026-11-30') r), '2026-11-30'::date,
  'range: period_end is end_date');
select is((select gross_sales from public.admin_profit_report('month', '2026-11-01', '2026-11-30')), 3340::numeric, 'gross_sales is an exact integer');
select is((select cogs from public.admin_profit_report('month', '2026-11-01', '2026-11-30')), 1250::numeric, 'cogs is an exact integer');

-- Shrinkage (#60), worked example: month and range
select is(pg_temp.sh('month', '2026-11-01', '2026-11-30', '2026-11-01'), '200|120|-100|120|340|350',
  'month: damaged 200, missing 120, found -100, other 120, shrinkage 340, profit after shrinkage 350');
select is(pg_temp.sh('range', '2026-11-01', '2026-11-30', '2026-11-01'), '200|120|-100|120|340|350', 'range gives the same shrinkage as the month');
select is((select r.gross_profit from public.admin_profit_report('month', '2026-11-01', '2026-11-30') r), 690::numeric, 'gross profit stays 690 with adjustments');
select is((select r.shrinkage_damaged >= 0 and r.shrinkage_missing >= 0 and r.shrinkage_found <= 0
  from public.admin_profit_report('month', '2026-11-01', '2026-11-30') r), true, 'damaged and missing are never negative, found never positive');
select is((select r.shrinkage_other from public.admin_profit_report('day', '2026-11-18', '2026-11-18') r), 120::numeric, 'shrinkage columns are exact integers');
select is(pg_temp.sh('week', '2026-11-01', '2026-11-30', '2026-11-09'), '200|120|-100|0|220|-1090', 'week of 9 Nov: shrinkage 220, profit after shrinkage -1090');
select is(pg_temp.sh('week', '2026-11-01', '2026-11-30', '2026-11-16'), '0|0|0|120|120|-120',
  'week of 16 Nov has only an adjustment: shrinkage 120, profit after shrinkage -120');
select is(pg_temp.p('week', '2026-11-01', '2026-11-30', '2026-11-16'), '0|0|0|0|0|0|0|0|0|0', 'an adjustment-only week has zero revenue, margin and every sales figure');
select is(pg_temp.sh('day', '2026-11-01', '2026-11-30', '2026-11-11'), '200|120|0|0|320|-320', 'day 11 Nov: shrinkage 320');
select is(pg_temp.sh('day', '2026-11-01', '2026-11-30', '2026-11-12'), '0|0|-100|0|-100|-610', 'day 12 Nov: shrinkage is negative when more was found than lost');
select is(pg_temp.sh('day', '2026-11-01', '2026-11-30', '2026-11-18'), '0|0|0|120|120|-120', 'day 18 Nov: an adjustment-only day');
select is(pg_temp.sh('day', '2026-11-01', '2026-11-30', '2026-11-03'), '0|0|0|0|0|560', 'a day with no adjustment has zeros and profit after shrinkage = gross profit');
select is((select r.profit_after_shrinkage > r.gross_profit from public.admin_profit_report('day', '2026-11-12', '2026-11-12') r), true,
  'profit after shrinkage can be greater than gross profit');
select is(pg_temp.sh('range', '2026-06-01', '2026-06-30', '2026-06-01'), '0|0|0|0|0|0', 'a range with no adjustment gives zero in all six columns');
select is((select count(*) from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r
  where r.shrinkage_damaged + r.shrinkage_missing + r.shrinkage_found + r.shrinkage_other <> r.shrinkage
  or r.gross_profit - r.shrinkage <> r.profit_after_shrinkage), 0::bigint, 'shrinkage adds up and profit_after_shrinkage = gross_profit - shrinkage on every day');
select is((select sum(r.shrinkage) from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r), 340::numeric, 'day rows add up to the month shrinkage');
select is((select sum(r.shrinkage) from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r), 340::numeric, 'week rows add up to the month shrinkage');
select is(pg_temp.sh('range', '2026-11-11', '2026-11-11', '2026-11-11'), '200|120|0|0|320|-320', 'a one-day range sees only that days adjustments');
select is(pg_temp.sh('range', '2026-11-12', '2026-11-30', '2026-11-12'), '0|0|-100|120|20|-730', 'a range starting 12 Nov skips the 11 Nov adjustments');

-- Shrinkage items
select is(pg_temp.shi('2026-11-01', '2026-11-30', 'Rice'), '200|120|-100|120|340|240', 'items: Rice shrinkage 340, profit after shrinkage 240');
select is(pg_temp.shi('2026-11-01', '2026-11-30', 'Sugar'), '0|0|0|0|0|110', 'items: Sugar has no adjustment, profit after shrinkage 110');
select is((select (sum(r.shrinkage_damaged), sum(r.shrinkage_missing), sum(r.shrinkage_found), sum(r.shrinkage_other), sum(r.shrinkage), sum(r.profit_after_shrinkage))::text
  from public.admin_profit_report_items('2026-11-01', '2026-11-30') r),
  (select (r.shrinkage_damaged, r.shrinkage_missing, r.shrinkage_found, r.shrinkage_other, r.shrinkage, r.profit_after_shrinkage)::text
  from public.admin_profit_report('range', '2026-11-01', '2026-11-30') r), 'item shrinkage columns add up to the range row');

-- Worked example: weeks
select is((select count(*) from public.admin_profit_report('week', '2026-11-01', '2026-11-30')), 6::bigint, 'week over November returns 6 rows');
select is((select string_agg(r.period_start::text, ',' order by r.period_start) from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r),
  '2026-10-26,2026-11-02,2026-11-09,2026-11-16,2026-11-23,2026-11-30', 'weeks start on Mondays, ascending');
select is((select r.period_end from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r order by r.period_start limit 1),
  '2026-11-01'::date, 'the first week ends on Sunday 1 Nov');
select is((select r.period_end from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r order by r.period_start desc limit 1),
  '2026-12-06'::date, 'the last week ends on 6 Dec (not clipped)');
select is(pg_temp.p('week', '2026-11-01', '2026-11-30', '2026-11-02'), '3340|0|3340|1800|540|1000|1780|1560|46.7|3', 'week of 2 Nov');
select is(pg_temp.p('week', '2026-11-01', '2026-11-30', '2026-11-09'), '0|1400|-1400|-600|0|-800|-530|-870|0|-3', 'week of 9 Nov: refunds only, negative revenue, margin 0, oversold -3');
select is((select count(*) from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r
  where r.period_start in ('2026-10-26', '2026-11-16', '2026-11-23', '2026-11-30')
  and (r.gross_sales, r.refunds, r.revenue, r.revenue_cash, r.revenue_card, r.revenue_mobile_money, r.cogs,
    r.gross_profit, r.margin_percent, r.oversold_units) = (0, 0, 0, 0, 0, 0, 0, 0, 0, 0)), 4::bigint, 'the other four weeks are all zero');
select is(pg_temp.p('week', '2026-11-01', '2026-11-30', '2026-11-30'), '0|0|0|0|0|0|0|0|0|0', 'the last week counts only 30 Nov (zero)');
select is(pg_temp.p('week', '2026-11-04', '2026-11-04', '2026-11-02'), '540|0|540|0|540|0|360|180|33.3|0', 'only activity inside the range counts in a partial week');

-- Worked example: days
select is((select count(*) from public.admin_profit_report('day', '2026-11-01', '2026-11-30')), 30::bigint, 'day over November returns 30 rows');
select is(pg_temp.p('day', '2026-11-01', '2026-11-30', '2026-11-03'), '1800|0|1800|1800|0|0|1240|560|31.1|0', 'day 3 Nov');
select is(pg_temp.p('day', '2026-11-01', '2026-11-30', '2026-11-04'), '540|0|540|0|540|0|360|180|33.3|0', 'day 4 Nov');
select is(pg_temp.p('day', '2026-11-01', '2026-11-30', '2026-11-05'), '1000|0|1000|0|0|1000|180|820|82|3', 'day 5 Nov: margin 82.0, oversold 3');
select is(pg_temp.p('day', '2026-11-01', '2026-11-30', '2026-11-10'), '0|600|-600|-600|0|0|-440|-160|0|0', 'day 10 Nov: refund of a cash sale by cash');
select is(pg_temp.p('day', '2026-11-01', '2026-11-30', '2026-11-12'), '0|800|-800|0|0|-800|-90|-710|0|-3', 'day 12 Nov: oversold units refunded subtract no cost');
select is((select count(*) from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r
  where r.period_start not in ('2026-11-03', '2026-11-04', '2026-11-05', '2026-11-10', '2026-11-12')
  and (r.gross_sales, r.refunds, r.revenue, r.cogs, r.gross_profit, r.margin_percent, r.oversold_units) = (0, 0, 0, 0, 0, 0, 0)),
  25::bigint, 'the other 25 days are all zero');
select is((select string_agg(r.period_start::text, ',' order by r.period_start) = string_agg(r.period_start::text, ',')
  from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r), true, 'rows come back in ascending order');

-- Items
select is((select count(*) from public.admin_profit_report_items('2026-11-01', '2026-11-30')), 2::bigint, 'two items have activity in November');
select is((select string_agg(r.item_name, ',') from public.admin_profit_report_items('2026-11-01', '2026-11-30') r), 'Rice,Sugar', 'items are ordered by name');
select is(pg_temp.it('2026-11-01', '2026-11-30', 'Rice'), '11|1740|1160|580|33.3|0', 'Rice: 15 sold, 4 refunded');
select is(pg_temp.it('2026-11-01', '2026-11-30', 'Sugar'), '1|200|90|110|55|0', 'Sugar (inactive, still listed): margin 55.0');
select is((select r.item_active from public.admin_profit_report_items('2026-11-01', '2026-11-30') r where r.item_name = 'Sugar'), false, 'item_active is false for Sugar');
select is((select r.item_unit from public.admin_profit_report_items('2026-11-01', '2026-11-30') r where r.item_name = 'Rice'), 'bag', 'item_unit is the current unit');
select is((select r.item_id from public.admin_profit_report_items('2026-11-01', '2026-11-30') r where r.item_name = 'Rice'), pg_temp.id('10000000', 1), 'item_id is the item id');
select is(pg_temp.it('2026-11-01', '2026-11-09', 'Rice'), '15|2340|1600|740|31.6|0', 'Rice before the refunds: 15 sold, revenue 2340, cogs 1600');
select is(pg_temp.it('2026-11-01', '2026-11-09', 'Sugar'), '5|1000|180|820|82|3', 'Sugar before the refunds: 5 sold, revenue 1000, cogs 180, oversold 3');
select is((select (sum(r.revenue), sum(r.cogs), sum(r.gross_profit), sum(r.oversold_units))::text
  from public.admin_profit_report_items('2026-11-01', '2026-11-30') r),
  (select (r.revenue, r.cogs, r.gross_profit, r.oversold_units)::text from public.admin_profit_report('range', '2026-11-01', '2026-11-30') r),
  'item rows add up to the range row');
select is((select (sum(r.revenue), sum(r.cogs), sum(r.gross_profit), sum(r.oversold_units))::text
  from public.admin_profit_report_items('2026-11-01', '2026-11-09') r),
  (select (r.revenue, r.cogs, r.gross_profit, r.oversold_units)::text from public.admin_profit_report('range', '2026-11-01', '2026-11-09') r),
  'item rows add up to the range row before the refunds');

-- Revenue by method always adds up to revenue
select is((select count(*) from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r
  where r.revenue_cash + r.revenue_card + r.revenue_mobile_money <> r.revenue), 0::bigint, 'day rows: the three methods add up to revenue');
select is((select count(*) from public.admin_profit_report('week', '2026-11-01', '2026-11-30') r
  where r.revenue_cash + r.revenue_card + r.revenue_mobile_money <> r.revenue), 0::bigint, 'week rows: the three methods add up to revenue');
select is((select count(*) from public.admin_profit_report('month', '2026-11-01', '2026-11-30') r
  where r.revenue_cash + r.revenue_card + r.revenue_mobile_money <> r.revenue), 0::bigint, 'month rows: the three methods add up to revenue');
select is((select count(*) from public.admin_profit_report('range', '2026-11-01', '2026-11-30') r
  where r.revenue_cash + r.revenue_card + r.revenue_mobile_money <> r.revenue), 0::bigint, 'range row: the three methods add up to revenue');
-- A cash sale refunded by mobile money lowers revenue_mobile_money, not revenue_cash.
select pg_temp.who('');
select pg_temp.sale(10, 1, 1, 150, 'cash', '2027-02-01 10:00:00+00');
select pg_temp.refund(10, 10, 1, 'mobile_money', '2027-02-01 11:00:00+00');
select pg_temp.who('a1');
select is(pg_temp.p('range', '2027-02-01', '2027-02-01', '2027-02-01'), '150|150|0|150|0|-150|0|0|0|0', 'a cash sale refunded by mobile money lowers mobile money only');

-- Costs come from the allocation rows, never from the batches
select pg_temp.who('');
update public.inventory_batches set cost_price = 999 where id = pg_temp.id('30000000', 2);
select pg_temp.who('a1');
select is(pg_temp.p('range', '2026-11-01', '2026-11-30', '2026-11-01'), '3340|1400|1940|1200|540|200|1250|690|35.6|0', 'changing a batch cost afterwards changes nothing');
select is(pg_temp.it('2026-11-01', '2026-11-30', 'Rice'), '11|1740|1160|580|33.3|0', 'items: changing a batch cost afterwards changes nothing');
select is(pg_temp.sh('range', '2026-11-01', '2026-11-30', '2026-11-01'), '200|999|-100|999|2098|-1408',
  'shrinkage uses the batch cost_price as it is now (B2 at 999)');
select pg_temp.who('');
update public.inventory_batches set cost_price = 120 where id = pg_temp.id('30000000', 2);
select pg_temp.who('a1');

-- Refund dates: a refund after the range is not counted; a refund of an earlier sale counts
-- where it is made
select pg_temp.who('');
select pg_temp.refund(3, 2, 1, 'card', '2026-12-02 10:00:00+00');
select pg_temp.who('a1');
select is(pg_temp.p('range', '2026-11-01', '2026-11-30', '2026-11-01'), '3340|1400|1940|1200|540|200|1250|690|35.6|0', 'a refund dated 2 Dec changes no November figure');
select is(pg_temp.p('range', '2026-12-01', '2026-12-31', '2026-12-01'), '0|180|-180|0|-180|0|-120|-60|0|0', 'the 2 Dec refund of a November sale counts in December');
select pg_temp.who('');
select pg_temp.item(30, 'Oct item', 40, 5);
select pg_temp.sale(30, 30, 2, 100, 'cash', '2026-10-20 10:00:00+00');
select pg_temp.refund(30, 30, 1, 'cash', '2026-11-10 12:00:00+00');
select pg_temp.who('a1');
select is(pg_temp.p('range', '2026-10-01', '2026-10-31', '2026-10-01'), '200|0|200|200|0|0|80|120|60|0', 'a refund of an October sale made in November is not in October');
select is(pg_temp.p('day', '2026-11-10', '2026-11-10', '2026-11-10'), '0|700|-700|-700|0|0|-480|-220|0|0', 'a refund of an October sale dated 10 Nov appears on 10 Nov');
select is(pg_temp.it('2026-11-01', '2026-11-30', 'Oct item'), '-1|-100|-40|-60|0|0', 'items: the refund of an October sale shows as negative net');

-- Shrinkage dates: boundaries, time zone, items with only adjustments, inactive items
select pg_temp.who('');
select pg_temp.item(80, 'Shrink edge', 10, 20);
insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by, created_at) values
  (pg_temp.id('ad000000', 20), pg_temp.id('30000000', 80), -1, 'missing', 'last second', pg_temp.uid('a1'), '2032-01-31 23:59:59+00'),
  (pg_temp.id('ad000000', 21), pg_temp.id('30000000', 80), -2, 'missing', 'first second', pg_temp.uid('a1'), '2032-02-01 00:00:00+00'),
  (pg_temp.id('ad000000', 22), pg_temp.id('30000000', 80), -1, 'missing', 'new york evening', pg_temp.uid('a1'), '2032-01-31 23:30:00-05');
select pg_temp.item(81, 'Shrink only', 7, 5);
update public.items set active = false where id = pg_temp.id('10000000', 81);
insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by, created_at) values
  (pg_temp.id('ad000000', 23), pg_temp.id('30000000', 81), -3, 'damaged', 'inactive item', pg_temp.uid('a1'), '2032-03-05 10:00:00+00');
select pg_temp.who('a1');
set time zone 'America/New_York';
select is(pg_temp.sh('range', '2032-01-01', '2032-01-31', '2032-01-01'), '0|10|0|0|10|-10', 'an adjustment at 23:59:59+00 on 31 Jan counts in January (New York session)');
select is(pg_temp.sh('range', '2032-02-01', '2032-02-29', '2032-02-01'), '0|30|0|0|30|-30',
  'adjustments at 00:00:00+00 on 1 Feb and 23:30-05 on 31 Jan (04:30 UTC on 1 Feb) count in February (New York session)');
reset time zone;
select is(pg_temp.sh('month', '2032-01-01', '2032-02-29', '2032-01-01'), '0|10|0|0|10|-10', 'month buckets: January');
select is(pg_temp.sh('month', '2032-01-01', '2032-02-29', '2032-02-01'), '0|30|0|0|30|-30', 'month buckets: February');
select is(pg_temp.sh('day', '2032-01-31', '2032-02-01', '2032-02-01'), '0|30|0|0|30|-30', 'day buckets: 1 Feb');
select is(pg_temp.shi('2032-01-01', '2032-01-31', 'Shrink edge'), '0|10|0|0|10|-10', 'items: the edge item in January');
select is(pg_temp.it('2032-03-01', '2032-03-31', 'Shrink only'), '0|0|0|0|0|0', 'an item with only an adjustment is listed with zero sales figures');
select is(pg_temp.shi('2032-03-01', '2032-03-31', 'Shrink only'), '21|0|0|0|21|-21', 'its shrinkage shows');
select is((select r.item_active from public.admin_profit_report_items('2032-03-01', '2032-03-31') r where r.item_name = 'Shrink only'), false, 'an inactive item with an adjustment is listed');
select is((select count(*) from public.admin_profit_report_items('2032-04-01', '2032-04-30')), 0::bigint, 'no adjustment and no sale gives no item');

-- Empty ranges
select is((select count(*) from public.admin_profit_report('month', '2026-06-01', '2026-06-30')), 1::bigint, 'month over an empty range returns one row');
select is(pg_temp.p('month', '2026-06-01', '2026-06-30', '2026-06-01'), '0|0|0|0|0|0|0|0|0|0', 'the empty month is all zeros');
select is((select count(*) from public.admin_profit_report('range', '2026-06-01', '2026-06-30')), 1::bigint, 'range over an empty range returns one row');
select is(pg_temp.p('range', '2026-06-01', '2026-06-30', '2026-06-01'), '0|0|0|0|0|0|0|0|0|0', 'the empty range is all zeros');
select is((select count(*) from public.admin_profit_report_items('2026-06-01', '2026-06-30')), 0::bigint, 'items over an empty range returns no rows');

-- Month buckets
select is((select string_agg(r.period_start || ' ' || r.period_end, ',' order by r.period_start) from public.admin_profit_report('month', '2026-11-30', '2026-12-01') r),
  '2026-11-01 2026-11-30,2026-12-01 2026-12-31', 'month over 30 Nov to 1 Dec returns 2 rows');
select is((select r.period_end from public.admin_profit_report('month', '2028-02-10', '2028-02-12') r), '2028-02-29'::date, 'February 2028 ends on the 29th');
select is((select count(*) from public.admin_profit_report('day', '2026-11-14', '2026-11-14')), 1::bigint, 'start_date = end_date is one day');

-- Dates and time zone: boundaries. Sales at 2028-03-14 23:59:59.999999+00 (price 1),
-- 2028-03-15 00:00:00+00 (price 10) and 2028-03-14 23:30:00-01 = 00:30 UTC on the 15th (price 100).
select pg_temp.who('');
select pg_temp.item(40, 'Edge item', 0, 0);
select pg_temp.sale(40, 40, 1, 1, 'cash', '2028-03-14 23:59:59.999999+00');
select pg_temp.sale(41, 40, 1, 10, 'cash', '2028-03-15 00:00:00+00');
select pg_temp.sale(42, 40, 1, 100, 'cash', '2028-03-14 23:30:00-01');
-- A sale with no lines adds 0.
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
values (pg_temp.id('a1000000', 43), pg_temp.uid('c1'), pg_temp.id('50000000', 1), '2028-03-14 12:00:00+00', 'cash');
select pg_temp.who('a1');
set time zone 'America/New_York';
select is(pg_temp.p('day', '2028-03-14', '2028-03-15', '2028-03-14'), '1|0|1|1|0|0|0|1|100|1', 'New York session: 14 March holds only the sale at 23:59:59.999999+00 (shortfall 1, none sold from stock)');
select is(pg_temp.p('day', '2028-03-14', '2028-03-15', '2028-03-15'), '110|0|110|110|0|0|0|110|100|2', '00:00 UTC and 23:30-01 are both on 15 March');
select is((select count(*) from public.admin_profit_report('day', '2028-03-14', '2028-03-14') r where r.period_start = '2028-03-14'), 1::bigint,
  'a one-day range in a New York session returns that day');
reset time zone;
select is(pg_temp.p('day', '2028-03-14', '2028-03-15', '2028-03-14'), '1|0|1|1|0|0|0|1|100|1', 'the same result in the default time zone');

-- Money is numeric and never overflows
select pg_temp.who('');
select pg_temp.item(50, 'Huge item', 0, 0);
select pg_temp.sale(50, 50, 9007199254740991, 9007199254740991, 'cash', '2029-01-05 10:00:00+00');
select pg_temp.who('a1');
select is((select r.revenue from public.admin_profit_report('range', '2029-01-05', '2029-01-05') r),
  81129638414606663681390495662081::numeric, 'a line of 9007199254740991 at 9007199254740991 gives an exact revenue');

-- Margin rounding. Profit 1 over revenue 8, 16, 3; profit 2 over 3; loss of 1 over 16;
-- price 0 with cost 100.
select pg_temp.who('');
select pg_temp.item(60, 'M8', 7, 1);
select pg_temp.item(61, 'M16', 15, 1);
select pg_temp.item(62, 'M3a', 2, 1);
select pg_temp.item(63, 'M3b', 1, 1);
select pg_temp.item(64, 'MNeg', 17, 1);
select pg_temp.item(65, 'MFree', 100, 1);
select pg_temp.sale(60, 60, 1, 8, 'cash', '2030-01-01 10:00:00+00');
select pg_temp.sale(61, 61, 1, 16, 'cash', '2030-01-02 10:00:00+00');
select pg_temp.sale(62, 62, 1, 3, 'cash', '2030-01-03 10:00:00+00');
select pg_temp.sale(63, 63, 1, 3, 'cash', '2030-01-04 10:00:00+00');
select pg_temp.sale(64, 64, 1, 16, 'cash', '2030-01-05 10:00:00+00');
select pg_temp.sale(65, 65, 1, 0, 'cash', '2030-01-06 10:00:00+00');
select pg_temp.who('a1');
select is(pg_temp.m('2030-01-01', '2030-01-01'), 12.5::numeric, 'profit 1 / revenue 8 gives 12.5');
select is(pg_temp.m('2030-01-02', '2030-01-02'), 6.3::numeric, 'profit 1 / revenue 16 gives 6.3 (half rounds up)');
select is(pg_temp.m('2030-01-03', '2030-01-03'), 33.3::numeric, 'profit 1 / revenue 3 gives 33.3');
select is(pg_temp.m('2030-01-04', '2030-01-04'), 66.7::numeric, 'profit 2 / revenue 3 gives 66.7');
select is(pg_temp.m('2030-01-05', '2030-01-05'), -6.3::numeric, 'profit -1 / revenue 16 gives -6.3 (half rounds away from zero)');
select is(pg_temp.p('range', '2030-01-06', '2030-01-06', '2030-01-06'), '0|0|0|0|0|0|100|-100|0|0', 'a sale at price 0 with cost 100: profit -100, margin 0');
select is((select r.margin_percent from public.admin_profit_report_items('2030-01-06', '2030-01-06') r), 0::numeric, 'items: the same margin rule');
select is((select r.margin_percent from public.admin_profit_report_items('2030-01-02', '2030-01-02') r), 6.3::numeric, 'items: margin 6.3');
-- Revenue 0 with a non-zero profit: sold 2 at 5 (cost 1), refunded both: revenue 0, profit 0;
-- sold at 5 and refunded at the original price with one unit's cost still unreturned.
select pg_temp.who('');
select pg_temp.item(66, 'Zero rev', 1, 2);
select pg_temp.sale(66, 66, 2, 5, 'cash', '2030-02-01 10:00:00+00');
select pg_temp.refund(66, 66, 2, 'cash', '2030-02-01 11:00:00+00');
select pg_temp.who('a1');
select is(pg_temp.p('range', '2030-02-01', '2030-02-01', '2030-02-01'), '10|10|0|0|0|0|0|0|0|0', 'sold and fully refunded: all zeros, margin 0');
select is(pg_temp.it('2030-02-01', '2030-02-01', 'Zero rev'), '0|0|0|0|0|0', 'items: net zero items are still listed');

-- Items: the tie-break on id and the current name
select pg_temp.who('');
select pg_temp.item(70, 'Twin', 1, 0);
select pg_temp.item(71, 'Twin', 1, 0);
select pg_temp.sale(70, 71, 1, 5, 'cash', '2031-01-01 10:00:00+00');
select pg_temp.sale(71, 70, 1, 5, 'cash', '2031-01-01 11:00:00+00');
select pg_temp.who('a1');
select is((select string_agg(r.item_id::text, ',') from public.admin_profit_report_items('2031-01-01', '2031-01-01') r),
  pg_temp.id('10000000', 70) || ',' || pg_temp.id('10000000', 71), 'items with the same name are ordered by id');

-- Same data and arguments give the same rows
select is((select string_agg(r::text, ';') from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r),
  (select string_agg(r::text, ';') from public.admin_profit_report('day', '2026-11-01', '2026-11-30') r), 'the same arguments give the same rows');

-- Argument checks (as the Admin)
select throws_ok($$select * from public.admin_profit_report(null, '2026-11-01', '2026-11-30')$$, '22023', null, 'null period');
select throws_ok($$select * from public.admin_profit_report('day', null, '2026-11-30')$$, '22023', null, 'null start_date');
select throws_ok($$select * from public.admin_profit_report('day', '2026-11-01', null)$$, '22023', null, 'null end_date');
select throws_ok($$select * from public.admin_profit_report('Day', '2026-11-01', '2026-11-30')$$, '22023', null, 'period Day');
select throws_ok($$select * from public.admin_profit_report(' day', '2026-11-01', '2026-11-30')$$, '22023', null, 'period with a space');
select throws_ok($$select * from public.admin_profit_report('year', '2026-11-01', '2026-11-30')$$, '22023', null, 'period year');
select throws_ok($$select * from public.admin_profit_report('', '2026-11-01', '2026-11-30')$$, '22023', null, 'empty period');
select throws_ok($$select * from public.admin_profit_report('day', '2026-11-30', '2026-11-01')$$, '22023', null, 'end before start');
select throws_ok($$select * from public.admin_profit_report('day', '1999-12-31', '2000-01-02')$$, '22023', null, 'start before 2000-01-01');
select throws_ok($$select * from public.admin_profit_report('day', '2100-12-30', '2101-01-01')$$, '22023', null, 'end after 2100-12-31');
select throws_ok($$select * from public.admin_profit_report('day', '-infinity', '2026-11-01')$$, '22023', null, 'start -infinity');
select throws_ok($$select * from public.admin_profit_report('day', '2026-11-01', 'infinity')$$, '22023', null, 'end infinity');
select throws_ok($$select * from public.admin_profit_report('range', '2026-01-01', '2028-09-27')$$, '22023', null, '1001 days');
select is((select count(*) from public.admin_profit_report('day', '2026-01-01', '2028-09-26')), 1000::bigint, 'exactly 1000 days succeeds with 1000 day rows');
select lives_ok($$select * from public.admin_profit_report('range', '2000-01-01', '2002-09-26')$$, 'the lower bound 2000-01-01 is allowed');
select lives_ok($$select * from public.admin_profit_report('day', '2100-12-01', '2100-12-31')$$, 'the upper bound 2100-12-31 is allowed');
select throws_ok($$select * from public.admin_profit_report_items(null, '2026-11-30')$$, '22023', null, 'items: null start_date');
select throws_ok($$select * from public.admin_profit_report_items('2026-11-01', null)$$, '22023', null, 'items: null end_date');
select throws_ok($$select * from public.admin_profit_report_items('2026-11-30', '2026-11-01')$$, '22023', null, 'items: end before start');
select throws_ok($$select * from public.admin_profit_report_items('1999-12-31', '2000-01-02')$$, '22023', null, 'items: start before 2000-01-01');
select throws_ok($$select * from public.admin_profit_report_items('2100-12-30', '2101-01-01')$$, '22023', null, 'items: end after 2100-12-31');
select throws_ok($$select * from public.admin_profit_report_items('-infinity', '2026-11-01')$$, '22023', null, 'items: start -infinity');
select throws_ok($$select * from public.admin_profit_report_items('2026-11-01', 'infinity')$$, '22023', null, 'items: end infinity');
select throws_ok($$select * from public.admin_profit_report_items('2026-01-01', '2028-09-27')$$, '22023', null, 'items: 1001 days');
select lives_ok($$select * from public.admin_profit_report_items('2026-01-01', '2028-09-26')$$, 'items: exactly 1000 days succeeds');

-- Security: 42501 comes first, even with bad arguments
-- Runs sql as caller w and expects 42501 from the report.
create function pg_temp.denied(w text, q text, label text) returns text language plpgsql as $$
begin
  perform pg_temp.who(w);
  return throws_ok(q, '42501', 'only an active admin can read the profit report', label);
end $$;
create temp table callers (who text, label text);
insert into callers values ('b1', 'buyer'), ('c1', 'cashier'), ('a2', 'inactive admin'),
  ('c2', 'inactive cashier'), ('d1', 'user with no role'), ('e1', 'user with no profile'),
  ('nosub', 'token with no sub'), ('svc', 'service_role'), ('', 'no user');
select pg_temp.denied(c.who, $$select * from public.admin_profit_report('range', '2026-11-01', '2026-11-30')$$, c.label || ': admin_profit_report is refused') from callers c;
select pg_temp.denied(c.who, $$select * from public.admin_profit_report('year', null, 'infinity')$$, c.label || ': bad arguments still give 42501') from callers c;
select pg_temp.denied(c.who, $$select * from public.admin_profit_report_items('2026-11-01', '2026-11-30')$$, c.label || ': admin_profit_report_items is refused') from callers c;
select pg_temp.denied(c.who, $$select * from public.admin_profit_report_items('2026-11-30', '2026-11-01')$$, c.label || ': items with bad arguments still give 42501') from callers c;
select pg_temp.who('a1');

-- Roles for real: the Admin through the authenticated role; anon has no execute grant
set local role authenticated;
select is((select count(*) from public.admin_profit_report('range', '2026-11-01', '2026-11-30')), 1::bigint, 'authenticated Admin can call admin_profit_report');
select is((select count(*) from public.admin_profit_report_items('2026-11-01', '2026-11-30')), 3::bigint, 'authenticated Admin can call admin_profit_report_items');
reset role;
set local role anon;
select throws_ok($$select * from public.admin_profit_report('range', '2026-11-01', '2026-11-30')$$, '42501',
  'permission denied for function admin_profit_report', 'anon cannot execute admin_profit_report');
select throws_ok($$select * from public.admin_profit_report_items('2026-11-01', '2026-11-30')$$, '42501',
  'permission denied for function admin_profit_report_items', 'anon cannot execute admin_profit_report_items');
reset role;
select pg_temp.who('');

select * from finish();
rollback;
