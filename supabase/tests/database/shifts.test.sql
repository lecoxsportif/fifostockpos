begin;
select plan(380);

-- The security migration (#16) removes the PUBLIC execute default on new functions, so the
-- temporary helpers below must be granted back to be callable after `set local role`.
alter default privileges for role postgres grant execute on functions to public;

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
-- a1 admin, a2 inactive admin, b1 buyer, c1/c2 cashiers, d1 no role,
-- e1..e3 and f1..f9 extra cashiers, d2..d4 cashiers whose shifts hold the "sale of another shift" cases (#107) (one open shift each, so one scenario per cashier).
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000' || p || g)::uuid, p || g || '@example.com'
from unnest(array['e', 'f']) p, generate_series(1, 9) g;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d2', 'other-shift1@example.com'),
  ('00000000-0000-0000-0000-0000000000d3', 'other-shift2@example.com'),
  ('00000000-0000-0000-0000-0000000000d4', 'other-shift3@example.com');
update public.profiles set role = 'cashier' where id::text ~ '-0000000000d[2-4]$';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c2';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000[ef][1-9]$';

-- Helpers (temporary, postgres only). The readers are security definer so that they
-- can be called while a test runs as another role.
create function pg_temp.sid(n int) returns uuid language sql as $$ select ('50000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.uid(c text) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || c)::uuid $$;
create function pg_temp.sale_id(n int) returns uuid language sql as $$ select ('a1000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.line_id(n int) returns uuid language sql as $$ select ('b1000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.rid(n int) returns uuid language sql as $$ select ('e1000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
-- Sets the caller: '' = service key (no user), 'anon' = anonymous, else a user id suffix.
create function pg_temp.who(u text) returns void language sql as $$
  select set_config('request.jwt.claims', case u when '' then '' when 'anon' then '{"role":"anon"}' else '{"sub":"00000000-0000-0000-0000-0000000000' || u || '","role":"authenticated"}' end, true) $$;
-- Opens shift n for cashier c (service key insert).
create function pg_temp.mkshift(n int, c text, opened text, flt numeric) returns void language sql as $$
  insert into public.shifts (id, cashier_id, opened_at, opening_float) values (pg_temp.sid(n), pg_temp.uid(c), opened::timestamptz, flt) $$;
-- Sale s of shift sh, and its line l (item 1 has a huge batch, so nothing is oversold).
create function pg_temp.mksale(s int, sh int, m text, c text, dt text default '2026-11-14 09:00:00+00') returns void language sql as $$
  insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
  values (pg_temp.sale_id(s), pg_temp.uid(c), pg_temp.sid(sh), dt::timestamptz, m::public.payment_method) $$;
create function pg_temp.mkline(l int, s int, q numeric, p numeric) returns void language sql as $$
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line_id(l), pg_temp.sale_id(s), '10000000-0000-0000-0001-000000000001', q, p) $$;
-- A refund belongs to the shift sh (#112: refunds.shift_id, set here as the service key may);
-- sh null = a refund that counts in no shift.
create function pg_temp.mkref(r int, l int, q numeric, m text, c text, dt text, sh int default null) returns void language sql as $$
  insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id)
  values (pg_temp.rid(r), pg_temp.line_id(l), q, 'test', m::public.payment_method, pg_temp.uid(c), dt::timestamptz,
    case when sh is null then null else pg_temp.sid(sh) end) $$;
-- Re-sends an open shift the way a client does; returns the number of rows created.
create function pg_temp.resend(n int, c text, opened text, flt numeric) returns int language plpgsql as $$
declare k int;
begin
  insert into public.shifts (id, cashier_id, opened_at, opening_float)
  values (pg_temp.sid(n), pg_temp.uid(c), opened::timestamptz, flt)
  on conflict (id) do nothing;
  get diagnostics k = row_count;
  return k;
end $$;
-- One column of shift n as text ('-' for null).
create function pg_temp.col(n int, c text) returns text language plpgsql security definer as $$
declare r text;
begin
  execute format('select coalesce(%I::text, ''-'') from public.shifts where id = $1', c) into r using pg_temp.sid(n);
  return r;
end $$;
-- Hash of the whole row, to prove nothing changed.
create function pg_temp.rowh(n int) returns text language sql security definer as $$
  select md5(to_jsonb(s)::text) from public.shifts s where s.id = pg_temp.sid(n) $$;
create function pg_temp.nflags(n int) returns int language sql security definer as $$
  select count(*)::int from public.flags f where f.type = 'cash_variance' and f.reference_id = pg_temp.sid(n) $$;
create function pg_temp.flagd(n int) returns jsonb language sql security definer as $$
  select f.details from public.flags f where f.type = 'cash_variance' and f.reference_id = pg_temp.sid(n) $$;
create function pg_temp.flagf(n int, c text) returns text language plpgsql security definer as $$
declare r text;
begin
  execute format('select %I::text from public.flags where type = ''cash_variance'' and reference_id = $1', c) into r using pg_temp.sid(n);
  return r;
end $$;
create function pg_temp.flagid(n int) returns uuid language sql security definer as $$
  select f.id from public.flags f where f.type = 'cash_variance' and f.reference_id = pg_temp.sid(n) $$;
create function pg_temp.fid(n int, k int) returns uuid language sql security definer as $$
  select id from (select f.id, row_number() over (order by f.created_at, f.id) rn from public.flags f where f.type = 'cash_variance' and f.reference_id = pg_temp.sid(n)) x where rn = k $$;
create function pg_temp.fdet(n int, k int) returns jsonb language sql security definer as $$
  select f.details from public.flags f where f.id = pg_temp.fid(n, k) $$;
create function pg_temp.fst(n int, k int) returns text language sql security definer as $$
  select f.status::text || '/' || f.reference_type::text || '/' || (f.reference_id = pg_temp.sid(n))::text from public.flags f where f.id = pg_temp.fid(n, k) $$;
create function pg_temp.fh(n int, k int) returns text language sql security definer as $$
  select md5(to_jsonb(f)::text) from public.flags f where f.id = pg_temp.fid(n, k) $$;
create temp table res (k text primary key, v text);
grant all on res to public;

-- Stock: one huge batch of item 1.
insert into public.items (id, name, unit) values ('10000000-0000-0000-0001-000000000001', 'Item 1', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
values ('30000000-0000-0000-0001-000000000001', '10000000-0000-0000-0001-000000000001', 400, 500, 1000000, 1000000, 'active', '2026-01-01 00:00:00+00');

-- Data of the two worked examples (service key). Shift 1 is c1's, shift 2 is c2's.
select pg_temp.who('');
-- Shifts 98 (d2), 99 (d3) and 97 (d4) belong to cashiers of their own: they are the shifts of
-- the sales "of another shift" below (a sale needs a real shift of the same cashier, #107).
-- Their cashiers have no refunds. A refund names its shift explicitly (#112), whatever sale it refunds.
select pg_temp.mkshift(98, 'd2', '2026-11-01 08:00:00+00', 0);
select pg_temp.mkshift(99, 'd3', '2026-11-01 08:00:00+00', 0);
select pg_temp.mkshift(97, 'd4', '2026-11-01 08:00:00+00', 0);
select pg_temp.mkshift(1, 'c1', '2026-11-14 08:00:00+00', 10000);
select pg_temp.mkshift(2, 'c2', '2026-11-14 08:00:00+00', 0);
-- Example 1: one cash sale of 5000 (2 x 1500 and 1 x 2000), a sale without lines (counts 0),
-- a cash refund of 1000 on a line of another sale (shift 1's), and a refund before the shift
-- opened (shift_id null: it counts in no shift, as a refund of no shift does under #112).
select pg_temp.mksale(1, 1, 'cash', 'c1');
select pg_temp.mkline(1, 1, 2, 1500);
select pg_temp.mkline(2, 1, 1, 2000);
select pg_temp.mksale(2, 1, 'cash', 'c1');
select pg_temp.mksale(3, 98, 'cash', 'd2');
select pg_temp.mkline(3, 3, 5, 1000);
select pg_temp.mkref(1, 3, 1, 'cash', 'c1', '2026-11-14 12:00:00+00', 1);
select pg_temp.mkref(5, 3, 1, 'cash', 'c1', '2026-11-14 07:00:00+00');
-- Example 2: card sale 3000, Mobile Money sale 800, card refund 500, cash refund 200 on a
-- Mobile Money line.
select pg_temp.mksale(4, 2, 'card', 'c2');
select pg_temp.mkline(4, 4, 3, 1000);
select pg_temp.mksale(5, 2, 'mobile_money', 'c2');
select pg_temp.mkline(5, 5, 4, 200);
select pg_temp.mksale(6, 99, 'card', 'd3');
select pg_temp.mkline(6, 6, 3, 500);
select pg_temp.mkref(3, 6, 1, 'card', 'c2', '2026-11-14 11:00:00+00', 2);
select pg_temp.mkref(4, 5, 1, 'cash', 'c2', '2026-11-14 11:00:00+00', 2);

-- Schema
select has_table('public', 'shifts', 'shifts table exists');
select is((select string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'shifts'),
  'id:uuid:NO,cashier_id:uuid:NO,opened_at:timestamp with time zone:NO,opening_float:numeric:NO,closed_at:timestamp with time zone:YES,counted_cash:numeric:YES,expected_cash:numeric:YES,cash_variance:numeric:YES,card_total:numeric:YES,mobile_money_total:numeric:YES,recalculated_at:timestamp with time zone:YES,created_at:timestamp with time zone:NO',
  'shifts has exactly the specified columns, types and nullability');
select col_is_pk('public', 'shifts', 'id', 'shifts primary key is id');
select col_hasnt_default('public', 'shifts', 'id', 'shifts.id has no default (client supplied)');
select col_has_default('public', 'shifts', 'created_at', 'shifts.created_at has a default');
select col_is_fk('public', 'shifts', 'cashier_id', 'shifts.cashier_id references profiles');
select is((select string_agg(confdeltype::text, ',') from pg_constraint where conrelid = 'public.shifts'::regclass and contype = 'f'), 'r', 'the cashier foreign key is on delete restrict');
select has_index('public', 'shifts', 'shifts_cashier_id_opened_at_idx', array['cashier_id', 'opened_at'], 'index on shifts (cashier_id, opened_at)');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'shifts_one_open_per_cashier' and indexdef like '%UNIQUE%' and indexdef like '%(cashier_id)%' and indexdef like '%WHERE (closed_at IS NULL)%'), 1, 'one open shift per cashier: partial unique index exists');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'flags_one_per_shift'), 0, 'flags_one_per_shift is gone (#117)');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and tablename = 'flags' and indexdef like '%UNIQUE%' and indexdef like '%cash_variance%'), 0, 'no unique index on cash_variance flags remains (#117)');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname in ('flags_one_per_line_and_type', 'flags_one_per_refund')), 2, 'the per-line and refund unique indexes are untouched');
select is((select count(*)::int from pg_constraint where conrelid = 'public.shifts'::regclass and conname = 'shifts_open_or_closed'), 1, 'the open-or-closed check exists');

-- opening_float bounds (service key). e1..e3 keep their open shifts for later scenarios.
select lives_ok($$select pg_temp.mkshift(11, 'e1', '2026-11-14 08:00:00+00', 0)$$, 'opening_float 0 is accepted');
select lives_ok($$select pg_temp.mkshift(12, 'e2', '2026-11-14 08:00:00+00', 10000)$$, 'opening_float 10000 is accepted');
select lives_ok($$select pg_temp.mkshift(13, 'e3', (now() + interval '1 day')::text, 9007199254740991)$$, 'opening_float 9007199254740991 is accepted');
select throws_ok($$select pg_temp.mkshift(100, 'c1', '2026-11-14 08:00:00+00', -1)$$, '23514', null, 'opening_float -1 is rejected');
select throws_ok($$select pg_temp.mkshift(100, 'c1', '2026-11-14 08:00:00+00', 100.5)$$, '23514', null, 'opening_float 100.5 is rejected');
select throws_ok($$select pg_temp.mkshift(100, 'c1', '2026-11-14 08:00:00+00', 9007199254740992)$$, '23514', null, 'opening_float 9007199254740992 is rejected');
select throws_ok($$select pg_temp.mkshift(100, 'c1', '2026-11-14 08:00:00+00', 'NaN')$$, '23514', null, 'opening_float NaN is rejected');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (pg_temp.sid(100), pg_temp.uid('c1'), now(), null)$$, '23502', null, 'opening_float null fails not-null');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (pg_temp.sid(100), gen_random_uuid(), now(), 0)$$, '23503', null, 'an unknown cashier_id fails the foreign key');

-- Check constraints on the closed state, reached through the one allowed update shape (f9)
select pg_temp.mkshift(80, 'f9', '2026-11-14 08:00:00+00', 0);
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 100, expected_cash = 100, cash_variance = 5, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'cash_variance must equal counted_cash - expected_cash');
select throws_ok($$update public.shifts set closed_at = '2026-11-13', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'closed_at before opened_at is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 100.5, expected_cash = 0, cash_variance = 100.5, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'fractional counted_cash is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = -1, expected_cash = 0, cash_variance = -1, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'negative counted_cash is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 9007199254740992, expected_cash = 0, cash_variance = 9007199254740992, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'counted_cash above 9007199254740991 is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = -100.5, cash_variance = 100.5, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'fractional expected_cash is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0.5, mobile_money_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'fractional card_total is rejected');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0, mobile_money_total = 0.5 where id = pg_temp.sid(80)$$, '23514', null, 'fractional mobile_money_total is rejected');
-- With the update guard off, the table check itself is visible.
alter table public.shifts disable trigger shifts_guard_update;
select throws_ok($$update public.shifts set expected_cash = 5 where id = pg_temp.sid(80)$$, '23514', null, 'an open shift cannot have a result column');
select throws_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0 where id = pg_temp.sid(80)$$, '23514', null, 'a closed shift must have all five results');
select throws_ok($$update public.shifts set cash_variance = 1 where id = pg_temp.sid(80)$$, '23514', null, 'an open shift cannot have a cash_variance');
alter table public.shifts enable always trigger shifts_guard_update;
select lives_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = -100, cash_variance = 100, card_total = -5, mobile_money_total = -3 where id = pg_temp.sid(80)$$, 'negative expected_cash, card_total and mobile_money_total are accepted');
select is(pg_temp.col(80, 'expected_cash') || '/' || pg_temp.col(80, 'card_total'), '-100/-5', 'negative totals are stored as such');

-- Opening a shift (insert)
-- Signed-in cashier f8: the stored cashier_id and created_at are the server's.
select pg_temp.who('f8');
insert into res values ('sent', (now() - interval '6 hours')::text);
select lives_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, created_at) values (pg_temp.sid(60), pg_temp.uid('c2'), now() - interval '6 hours', 500, '2000-01-01')$$, 'a signed-in cashier opens a shift');
select pg_temp.who('');
select is(pg_temp.col(60, 'cashier_id'), '00000000-0000-0000-0000-0000000000f8', 'cashier_id is the caller even when another is sent');
select is(pg_temp.col(60, 'created_at'), now()::text, 'created_at is now() even when another is sent');
select is(pg_temp.col(60, 'opened_at'), (select v from res where k = 'sent'), 'opened_at is stored as sent (hours in the past)');
-- Service key keeps the supplied cashier_id and created_at.
select lives_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, created_at) values (pg_temp.sid(62), pg_temp.uid('f7'), '2026-11-14 08:00:00+00', 0, '2001-01-01 00:00:00+00')$$, 'a service-key insert works');
select is(pg_temp.col(62, 'cashier_id') || '/' || pg_temp.col(62, 'created_at'), '00000000-0000-0000-0000-0000000000f7/2001-01-01 00:00:00+00', 'a service-key insert keeps cashier_id and created_at');
-- Every insert must be an open row.
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, closed_at) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, now())$$, '23514', null, 'service key: insert with closed_at fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, counted_cash) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'service key: insert with counted_cash fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, expected_cash) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'service key: insert with expected_cash fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, cash_variance) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'service key: insert with cash_variance fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, card_total) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'service key: insert with card_total fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, mobile_money_total) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'service key: insert with mobile_money_total fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, recalculated_at) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, now())$$, '23514', null, 'service key: insert with recalculated_at fails');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, closed_at, counted_cash, expected_cash, cash_variance, card_total, mobile_money_total) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, now(), 0, 0, 0, 0, 0)$$, '23514', null, 'service key: a complete closed row is rejected too');
select pg_temp.who('c1');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float, counted_cash) values (pg_temp.sid(101), pg_temp.uid('c1'), now(), 0, 0)$$, '23514', null, 'signed-in cashier: insert with counted_cash fails');
select pg_temp.who('');
select is((select count(*)::int from public.shifts where id in (pg_temp.sid(100), pg_temp.sid(101))), 0, 'no row was created by any rejected insert');
-- One open shift per cashier (f8 has shift 60 open).
select pg_temp.who('f8');
select is(pg_temp.resend(60, 'f8', '2020-01-01 00:00:00+00', 99), 0, 'open shift re-sent with on conflict do nothing creates no row');
select pg_temp.who('');
insert into res values ('h60', pg_temp.rowh(60));
select pg_temp.who('f8');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (pg_temp.sid(61), pg_temp.uid('f8'), now(), 0)$$, '23505', null, 'a second open shift of the same cashier fails 23505');
select pg_temp.who('');
select is(pg_temp.col(60, 'opening_float') || '/' || pg_temp.col(60, 'closed_at'), '500/-', 'the re-send changed nothing while open');
select is((select v from res where k = 'h60'), pg_temp.rowh(60), 'row unchanged after the re-send and the failed second open');
select is((select count(*)::int from public.shifts where cashier_id = pg_temp.uid('c1') and closed_at is null) + (select count(*)::int from public.shifts where cashier_id = pg_temp.uid('c2') and closed_at is null), 2, 'two different cashiers each have an open shift');

-- close_shift: shape
select is((select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.close_shift_result'::regclass and attnum > 0), 'shift_id,closed_at', 'close_shift result has exactly the columns shift_id and closed_at');
select is((select prorettype::regtype::text from pg_proc where oid = 'public.close_shift(uuid, numeric)'::regprocedure), 'close_shift_result', 'close_shift returns that one row type');
select is((select proretset from pg_proc where oid = 'public.close_shift(uuid, numeric)'::regprocedure), false, 'close_shift returns a single row');
select is((select string_agg(a, ',') from unnest((select proargnames from pg_proc where oid = 'public.close_shift(uuid, numeric)'::regprocedure)) a), 'shift_id,counted_cash', 'close_shift arguments are shift_id and counted_cash');
select is((select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'public.close_shift(uuid, numeric)'::regprocedure), true, 'close_shift is security definer with an empty search_path');
select is((select has_function_privilege('anon', 'public.close_shift(uuid, numeric)', 'execute') or exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.close_shift(uuid, numeric)'::regprocedure and x.grantee = 0)), false, 'close_shift: execute revoked from public and anon');
select is(has_function_privilege('authenticated', 'public.close_shift(uuid, numeric)', 'execute'), true, 'close_shift: execute granted to authenticated');
select is((select pg_get_function_result('public.recalculate_shift(uuid)'::regprocedure)), 'TABLE(expected_cash numeric, cash_variance numeric, card_total numeric, mobile_money_total numeric, changed boolean)', 'recalculate_shift returns the four numbers and changed');
select is((select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'public.recalculate_shift(uuid)'::regprocedure), true, 'recalculate_shift is security definer with an empty search_path');
select is((select has_function_privilege('anon', 'public.recalculate_shift(uuid)', 'execute') or exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.recalculate_shift(uuid)'::regprocedure and x.grantee = 0)), false, 'recalculate_shift: execute revoked from public and anon');
select is(has_function_privilege('authenticated', 'public.recalculate_shift(uuid)', 'execute'), true, 'recalculate_shift: execute granted to authenticated');
select is((select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and proname in ('shift_totals', 'raise_cash_variance_flag', 'close_shift', 'recalculate_shift', 'shifts_before_insert', 'shifts_guard_update') and proconfig = array['search_path=""']), 6, 'every function of this migration has an empty search_path');
select is((select count(*)::int from pg_proc p where pronamespace = 'public'::regnamespace and proname in ('shift_totals', 'raise_cash_variance_flag', 'shifts_before_insert', 'shifts_guard_update') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or exists (select 1 from aclexplode(p.proacl) x where x.grantee = 0))), 0, 'execute on the trigger and internal functions is revoked from public, anon and authenticated');
select is((select count(*)::int from pg_proc where proname = 'close_shift' and pronamespace = 'public'::regnamespace and prosrc ~ 'from public.shifts s where s.id = shift_id for update'), 1, 'close_shift locks the shift row for update');

-- close_shift: errors (f6 owns open shift 70)
select pg_temp.mkshift(70, 'f6', '2026-11-14 08:00:00+00', 0);
insert into res values ('h70', pg_temp.rowh(70));
set local role anon;
select pg_temp.who('anon');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'anonymous cannot execute close_shift');
reset role;
select pg_temp.who('');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'service key (no user): close_shift fails 42501');
select pg_temp.who('anon');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'anonymous claims: close_shift fails 42501');
set local role authenticated;
select pg_temp.who('a2');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'inactive admin: close_shift fails 42501');
select pg_temp.who('d1');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'user with no role: close_shift fails 42501');
select throws_ok($$select * from public.close_shift(null, null)$$, '42501', null, 'the role check comes before the argument checks');
select pg_temp.who('c2');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'another cashier cannot close the shift');
select pg_temp.who('a1');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 0)$$, '42501', null, 'an Admin cannot close the shift of a cashier either');
select pg_temp.who('f6');
select throws_ok($$select * from public.close_shift(null, 0)$$, '22023', null, 'null shift_id fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), null)$$, '22023', null, 'null counted_cash fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), -1)$$, '22023', null, 'negative counted_cash fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 100.5)$$, '22023', null, 'fractional counted_cash fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 'NaN'::numeric)$$, '22023', null, 'NaN counted_cash fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(70), 9007199254740992)$$, '22023', null, 'counted_cash above 9007199254740991 fails 22023');
select throws_ok($$select * from public.close_shift(pg_temp.sid(999), -1)$$, '22023', null, 'argument errors come before the lookup');
select throws_ok($$select * from public.close_shift(pg_temp.sid(999), 0)$$, 'P0002', null, 'unknown shift fails P0002');
reset role;
select pg_temp.who('');
select is(pg_temp.rowh(70), (select v from res where k = 'h70'), 'every failed close left the shift unchanged');
select is(pg_temp.nflags(70), 0, 'every failed close raised no flag');

-- Blind count, before the first close (c1, shift 1 is open)
set local role authenticated;
select pg_temp.who('c1');
insert into res select 'keys_before', string_agg(k, ',' order by k) from (select jsonb_object_keys(to_jsonb(m)) k from public.my_shifts m where m.id = pg_temp.sid(1)) x;
select is((select count(*)::int from public.my_shifts), 1, 'c1 sees only their own shift in my_shifts');
select is((select count(*)::int from public.my_shifts where id = pg_temp.sid(2)), 0, 'another cashier''s shift is not returned');
select is((select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'my_shifts'), 'id,opened_at,opening_float,closed_at,counted_cash,created_at', 'my_shifts has exactly the six columns');
select is((select string_agg(k, ',' order by k) from (select jsonb_object_keys(to_jsonb(m)) k from public.my_shifts m) x limit 1), 'closed_at,counted_cash,created_at,id,opened_at,opening_float', 'select * from my_shifts returns exactly the six columns');
select throws_ok($$select expected_cash from public.my_shifts$$, '42703', null, 'my_shifts has no expected_cash');
select throws_ok($$select cash_variance from public.my_shifts$$, '42703', null, 'my_shifts has no cash_variance');
select throws_ok($$select card_total from public.my_shifts$$, '42703', null, 'my_shifts has no card_total');
select throws_ok($$select mobile_money_total from public.my_shifts$$, '42703', null, 'my_shifts has no mobile_money_total');
select throws_ok($$select * from public.shifts$$, '42501', null, 'the cashier cannot select from shifts');
select throws_ok($$select expected_cash from public.shifts$$, '42501', null, 'the cashier cannot select expected_cash from shifts');
select is((select count(*)::int from public.flags), 0, 'the cashier reads 0 rows of flags (RLS)');

-- close_shift: example 1 (c1, shift 1). Float 10000, cash sale 5000, cash refund 1000.
insert into res select 'e1', c.closed_at::text from public.close_shift(pg_temp.sid(1), 13500) c;
select is((select count(*)::int from public.my_shifts where id = pg_temp.sid(1) and counted_cash = 13500 and closed_at is not null), 1, 'after the close c1 reads closed_at and counted_cash through my_shifts');
select is((select string_agg(k, ',' order by k) from (select jsonb_object_keys(to_jsonb(m)) k from public.my_shifts m where m.id = pg_temp.sid(1)) x), (select v from res where k = 'keys_before'), 'my_shifts columns are identical before and after the close');
select throws_ok($$select expected_cash from public.my_shifts$$, '42703', null, 'still no expected_cash after the close');
reset role;
select pg_temp.who('');
select is(pg_temp.col(1, 'expected_cash'), '14000', 'example 1: expected_cash is 14000');
select is(pg_temp.col(1, 'cash_variance'), '-500', 'example 1: cash_variance is -500');
select is(pg_temp.col(1, 'card_total') || '/' || pg_temp.col(1, 'mobile_money_total'), '0/0', 'example 1: card and Mobile Money totals are 0');
select is(pg_temp.col(1, 'counted_cash'), '13500', 'example 1: counted_cash is stored');
select is(pg_temp.col(1, 'closed_at'), now()::text, 'closed_at is the server time');
select is(pg_temp.col(1, 'closed_at'), (select v from res where k = 'e1'), 'close_shift returned the stored closed_at');
select is(pg_temp.nflags(1), 1, 'a non-zero variance creates exactly one flag');
select is(pg_temp.flagf(1, 'status') || '/' || pg_temp.flagf(1, 'reference_type') || '/' || pg_temp.flagf(1, 'type'), 'open/shift/cash_variance', 'the flag is an open cash_variance flag on the shift');
select is(pg_temp.flagd(1), '{"counted_cash": 13500, "expected_cash": 14000, "cash_variance": -500}'::jsonb, 'the flag details hold the three whole numbers');
select is((select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.flagd(1)) k), 'cash_variance,counted_cash,expected_cash', 'the flag details have exactly the three keys');

-- Retry by the same cashier, then a different count
set local role authenticated;
select pg_temp.who('c1');
select is((select c.closed_at::text from public.close_shift(pg_temp.sid(1), 13500.0) c), (select v from res where k = 'e1'), 'retry with 13500.0 returns the same closed_at');
select throws_ok($$select * from public.close_shift(pg_temp.sid(1), 13000)$$, '55000', 'shift is already closed', 'a different counted_cash on a closed shift fails 55000');
reset role;
select pg_temp.who('');
select is(pg_temp.col(1, 'counted_cash') || '/' || pg_temp.col(1, 'expected_cash') || '/' || pg_temp.col(1, 'closed_at'), '13500/14000/' || (select v from res where k = 'e1'), 'the retry and the rejected close changed nothing');
select is(pg_temp.nflags(1), 1, 'the retry created no second flag');

-- Example 2 (c2, shift 2): card and Mobile Money are not in expected cash; counted 0 is accepted
set local role authenticated;
select pg_temp.who('c2');
select is((select string_agg(k, ',' order by k) from (select jsonb_object_keys(to_jsonb(c)) k from public.close_shift(pg_temp.sid(2), 0) c) x), 'closed_at,shift_id', 'the returned row has the keys shift_id and closed_at only');
reset role;
select pg_temp.who('');
select is(pg_temp.col(2, 'card_total'), '2500', 'example 2: card_total is 2500 (card sale 3000 minus card refund 500)');
select is(pg_temp.col(2, 'mobile_money_total'), '800', 'example 2: mobile_money_total is 800 (the cash refund does not reduce it)');
select is(pg_temp.col(2, 'expected_cash'), '-200', 'example 2: the cash refund of 200 reduces expected_cash (negative is stored)');
select is(pg_temp.col(2, 'counted_cash') || '/' || pg_temp.col(2, 'cash_variance'), '0/200', 'example 2: counted_cash 0 is accepted, variance +200');
select is(pg_temp.nflags(2), 1, 'a positive variance creates one flag too');
select is(pg_temp.flagd(2), '{"counted_cash": 0, "expected_cash": -200, "cash_variance": 200}'::jsonb, 'a flag for a positive variance holds the numbers');

-- No sales: expected equals opening float; variance 0 creates no flag
set local role authenticated;
select pg_temp.who('e1');
select lives_ok($$select * from public.close_shift(pg_temp.sid(11), 0)$$, 'e1 closes a shift without sales');
select pg_temp.who('e2');
select lives_ok($$select * from public.close_shift(pg_temp.sid(12), 10000)$$, 'e2 closes a shift without sales');
select pg_temp.who('e3');
select lives_ok($$select * from public.close_shift(pg_temp.sid(13), 0)$$, 'e3 closes a shift opened in the future');
reset role;
select pg_temp.who('');
select is(pg_temp.col(11, 'expected_cash') || '/' || pg_temp.col(11, 'cash_variance') || '/' || pg_temp.col(11, 'card_total') || '/' || pg_temp.col(11, 'mobile_money_total'), '0/0/0/0', 'no sales, float 0: everything is 0');
select is(pg_temp.col(12, 'expected_cash') || '/' || pg_temp.col(12, 'cash_variance') || '/' || pg_temp.col(12, 'card_total') || '/' || pg_temp.col(12, 'mobile_money_total'), '10000/0/0/0', 'no sales: expected_cash equals opening_float');
select is(pg_temp.nflags(11) + pg_temp.nflags(12), 0, 'variance 0 creates no flag');
select is(pg_temp.col(13, 'closed_at'), pg_temp.col(13, 'opened_at'), 'closed_at is greatest(now(), opened_at)');

-- Two shifts of one cashier: sales and refunds of another shift are not included
select pg_temp.mkshift(3, 'c1', '2026-11-14 14:00:00+00', 0);
select pg_temp.mksale(7, 3, 'cash', 'c1', '2026-11-14 14:30:00+00');
select pg_temp.mkline(7, 7, 1, 999);
select pg_temp.mkref(2, 3, 1, 'cash', 'c1', '2026-11-14 15:00:00+00', 3);
select pg_temp.who('a1');
set local role authenticated;
select is((select r::text from public.recalculate_shift(pg_temp.sid(1)) r), '(14000,-500,0,0,f)', 'shift 1 does not include the sale and the refund of shift 3');
select pg_temp.who('c1');
select lives_ok($$select * from public.close_shift(pg_temp.sid(3), 0)$$, 'c1 opened and closed a second shift');
reset role;
select pg_temp.who('');
select is(pg_temp.col(3, 'expected_cash') || '/' || pg_temp.col(3, 'cash_variance'), '-1/1', 'shift 3 holds its own sale 999 and its own refund 1000 (negative expected_cash)');
select is(pg_temp.col(1, 'expected_cash'), '14000', 'the refund before shift 1 opened counted nowhere');

-- Closing while a sale has no lines synced yet is allowed (sale 2 of shift 1 has none)
select is((select count(*)::int from public.sales s where s.shift_id = pg_temp.sid(1) and not exists (select 1 from public.sale_lines l where l.sale_id = s.id)), 1, 'shift 1 was closed while one of its sales had no lines');

-- close_shift: idempotent offline path of f8 (open, close, open)
set local role authenticated;
select pg_temp.who('f8');
select lives_ok($$select * from public.close_shift(pg_temp.sid(60), 500)$$, 'f8 closes shift 60');
select pg_temp.who('');
reset role;
select is(pg_temp.resend(60, 'f8', '2020-01-01 00:00:00+00', 99), 0, 're-sent shift id after it is closed: no error, no row');
select is(pg_temp.col(60, 'opening_float') || '/' || pg_temp.col(60, 'counted_cash'), '500/500', 'the re-send of a closed shift changed nothing');
select pg_temp.who('f8');
select lives_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (pg_temp.sid(61), pg_temp.uid('f8'), now(), 0)$$, 'after the first is closed a new open succeeds');
select pg_temp.who('');
insert into res values ('h60b', pg_temp.rowh(60));
select is(pg_temp.resend(60, 'f8', '2020-01-01 00:00:00+00', 99), 0, 're-send of shift 60 while shift 61 is open: skipped, no 23505');
select is(pg_temp.rowh(60), (select v from res where k = 'h60b'), 'the shift row is unchanged');
select is(pg_temp.resend(61, 'f8', '2020-01-01 00:00:00+00', 99), 0, 're-send of the new open shift creates nothing');

-- recalculate_shift: errors
select pg_temp.mkshift(71, 'f5', '2026-11-14 08:00:00+00', 0);
select pg_temp.who('');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'service key cannot recalculate');
set local role anon;
select pg_temp.who('anon');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'anonymous cannot recalculate');
reset role;
set local role authenticated;
select pg_temp.who('c1');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'cashier cannot recalculate');
select pg_temp.who('b1');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'buyer cannot recalculate');
select pg_temp.who('d1');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'user with no role cannot recalculate');
select pg_temp.who('a2');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(70))$$, '42501', null, 'inactive admin cannot recalculate');
select throws_ok($$select * from public.recalculate_shift(null)$$, '42501', null, 'the role check comes first');
select pg_temp.who('a1');
select throws_ok($$select * from public.recalculate_shift(null)$$, '22023', null, 'null shift_id fails 22023');
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(999))$$, 'P0002', null, 'unknown shift fails P0002');
insert into res values ('h71', pg_temp.rowh(71));
select throws_ok($$select * from public.recalculate_shift(pg_temp.sid(71))$$, '55000', 'shift is not closed', 'an open shift fails 55000');
reset role;
select pg_temp.who('');
select is(pg_temp.rowh(71), (select v from res where k = 'h71'), 'the open shift is unchanged');

-- recalculate_shift: late-synced sale (f1)
select pg_temp.mkshift(21, 'f1', '2026-11-14 08:00:00+00', 10000);
set local role authenticated;
select pg_temp.who('f1');
select lives_ok($$select * from public.close_shift(pg_temp.sid(21), 10000)$$, 'f1 closes with counted 10000');
reset role;
select pg_temp.who('');
select is(pg_temp.col(21, 'cash_variance') || '/' || pg_temp.nflags(21)::text || '/' || pg_temp.col(21, 'recalculated_at'), '0/0/-', 'variance 0, no flag, never recalculated');
select pg_temp.mksale(21, 21, 'cash', 'f1', '2026-11-14 09:00:00+00');
select pg_temp.mkline(21, 21, 1, 700);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(21)) r), '(10700,-700,0,0,t)', 'late sale of 700: expected 10700, variance -700, changed');
reset role;
select pg_temp.who('');
select is(pg_temp.col(21, 'recalculated_at'), now()::text, 'recalculated_at is now()');
select is(pg_temp.col(21, 'counted_cash'), '10000', 'counted_cash never changes');
select is(pg_temp.nflags(21), 1, 'exactly one new flag');
select is(pg_temp.flagf(21, 'status'), 'open', 'the new flag is open');
select is(pg_temp.flagd(21), '{"counted_cash": 10000, "expected_cash": 10700, "cash_variance": -700}'::jsonb, 'the flag details hold the recalculated values');
select pg_temp.mksale(22, 21, 'cash', 'f1', '2026-11-14 09:30:00+00');
select pg_temp.mkline(22, 22, 1, 300);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(21)) r), '(11000,-1000,0,0,t)', 'a second late sale of 300 changes the shift row');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(21), 2, 'a changed variance raises a second flag');
select is(pg_temp.fdet(21, 1), '{"counted_cash": 10000, "expected_cash": 10700, "cash_variance": -700}'::jsonb, 'the first flag keeps its details (a snapshot)');
select is(pg_temp.fdet(21, 2), jsonb_build_object('counted_cash', 10000, 'expected_cash', 11000, 'cash_variance', -1000, 'supersedes_flag_id', pg_temp.fid(21, 1)), 'the second flag shows the current figure and points at the first');

-- A late sale (synced after the close) with the shift_id is counted; another shift's is not
select pg_temp.mkshift(22, 'f2', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f2');
select lives_ok($$select * from public.close_shift(pg_temp.sid(22), 0)$$, 'f2 closes with counted 0');
reset role;
select pg_temp.who('');
select pg_temp.mksale(23, 22, 'cash', 'f2', '2026-11-14 09:00:00+00');
select pg_temp.mkline(23, 23, 1, 400);
select pg_temp.mksale(24, 97, 'cash', 'd4', '2026-11-14 09:00:00+00');
select pg_temp.mkline(24, 24, 1, 555);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(22)) r), '(400,-400,0,0,t)', 'a late sale synced after the close is counted; a sale of another shift is not');
reset role;
select pg_temp.who('');

-- A late-synced cash refund is included
select pg_temp.mkshift(23, 'f3', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f3');
select lives_ok($$select * from public.close_shift(pg_temp.sid(23), 0)$$, 'f3 closes with counted 0');
reset role;
select pg_temp.who('');
select pg_temp.mksale(25, 97, 'cash', 'd4');
select pg_temp.mkline(25, 25, 5, 1000);
select pg_temp.mkref(10, 25, 2, 'cash', 'f3', '2026-11-14 10:00:00+00', 23);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(23)) r), '(-2000,2000,0,0,t)', 'a late cash refund of 2 x 1000 is included');
reset role;
select pg_temp.who('');

-- Nothing changed: changed is false and nothing is touched (f4)
select pg_temp.mkshift(24, 'f4', '2026-11-14 08:00:00+00', 100);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(24), 100)$$, 'f4 closes with counted 100');
reset role;
select pg_temp.who('');
insert into res values ('h24', pg_temp.rowh(24));
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(24)) r), '(100,0,0,0,f)', 'nothing changed: changed is false');
reset role;
select pg_temp.who('');
select is(pg_temp.rowh(24), (select v from res where k = 'h24'), 'no column changed');
select is(pg_temp.col(24, 'recalculated_at'), '-', 'recalculated_at is still null');

-- Cash variance refresh (#117): flags stay immutable, a changed variance raises a new flag
-- A: open flag +500, a late sale brings the variance to 0: nothing raised, old flag untouched
select pg_temp.who('');
select pg_temp.mkshift(201, 'f4', '2026-11-14 08:00:00+00', 1000);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(201), 1500)$$, 'shift 201 closes with counted 1500');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(201)::text || '/' || pg_temp.fst(201, 1), '1/open/shift/true', 'variance +500 is flagged once');
insert into res values ('h201', pg_temp.fh(201, 1));
select pg_temp.mksale(201, 201, 'cash', 'f4', '2026-11-14 09:30:00+00');
select pg_temp.mkline(201, 201, 1, 500);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(201)) r), '(1500,0,0,0,t)', 'a late sale of 500 brings the variance to 0');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(201), 1, 'variance 0 raises no new flag');
select is(pg_temp.fh(201, 1), (select v from res where k = 'h201'), 'the old flag is byte-for-byte unchanged');
select is(pg_temp.fst(201, 1), 'open/shift/true', 'the old flag is still open');
set local role authenticated;
select pg_temp.who('a1');
select is((select cash_variance from public.admin_shifts where id = pg_temp.sid(201)), 0::numeric, 'admin_shifts shows variance 0');
reset role;
select pg_temp.who('');
-- B: +500, +200, +100 chain; unchanged recalculations raise nothing; resolve_flag works on a superseded open flag
select pg_temp.who('');
select pg_temp.mkshift(202, 'f4', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(202), 500)$$, 'shift 202 closes with counted 500');
reset role;
select pg_temp.who('');
insert into res values ('h202', pg_temp.fh(202, 1));
select pg_temp.mksale(202, 202, 'cash', 'f4', '2026-11-14 09:30:00+00');
select pg_temp.mkline(202, 202, 1, 300);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(202)) r), '(300,200,0,0,t)', 'the variance moves to +200');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(202), 2, 'the shift now has two flags');
select is(pg_temp.fst(202, 2), 'open/shift/true', 'the new flag is open, reference_type shift, reference_id the shift');
select is(pg_temp.fdet(202, 2), jsonb_build_object('counted_cash', 500, 'expected_cash', 300, 'cash_variance', 200, 'supersedes_flag_id', pg_temp.fid(202, 1)), 'the new flag has the current figures and supersedes_flag_id');
select is(pg_temp.fh(202, 1), (select v from res where k = 'h202'), 'the superseded flag is byte-for-byte unchanged');
select is(pg_temp.fst(202, 1), 'open/shift/true', 'the superseded flag is still open');
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(202)) r), '(300,200,0,0,f)', 'recalculating again changes nothing');
reset role;
select pg_temp.who('');
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(202)) r), '(300,200,0,0,f)', 'and again');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(202), 2, 'two recalculations with an unchanged variance raise nothing');
select pg_temp.mksale(203, 202, 'cash', 'f4', '2026-11-14 09:30:00+00');
select pg_temp.mkline(203, 203, 1, 100);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(202)) r), '(400,100,0,0,t)', 'the variance moves to +100');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(202), 3, 'three flags in the chain');
select is(pg_temp.fdet(202, 3) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(202, 2)), 'the third points at the second');
select is(pg_temp.fdet(202, 2) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(202, 1)), 'the second points at the first');
select is(pg_temp.fdet(202, 3) -> 'cash_variance', '100'::jsonb, 'the third shows +100');
set local role authenticated;
select pg_temp.who('a1');
select lives_ok($$select public.resolve_flag(pg_temp.fid(202, 1), 'checked')$$, 'the Admin resolves flag 1 of shift 202');
reset role;
select pg_temp.who('');
select is(pg_temp.fst(202, 1) || '/' || pg_temp.fst(202, 2), 'resolved/shift/true/open/shift/true', 'resolve_flag worked on the superseded flag and touched nothing else');
-- C: a resolved flag is superseded by a new open flag and left as it is
select pg_temp.who('');
select pg_temp.mkshift(203, 'f4', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(203), 500)$$, 'shift 203 closes with counted 500');
reset role;
select pg_temp.who('');
set local role authenticated;
select pg_temp.who('a1');
select lives_ok($$select public.resolve_flag(pg_temp.fid(203, 1), 'checked')$$, 'the Admin resolves flag 1 of shift 203');
reset role;
select pg_temp.who('');
insert into res values ('h203', pg_temp.fh(203, 1));
select pg_temp.mksale(204, 203, 'cash', 'f4', '2026-11-14 09:30:00+00');
select pg_temp.mkline(204, 204, 1, 300);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(203)) r), '(300,200,0,0,t)', 'the variance moves to +200');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(203), 2, 'a new flag is raised after a resolved one');
select is(pg_temp.fst(203, 2), 'open/shift/true', 'the new flag is open');
select is(pg_temp.fdet(203, 2) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(203, 1)), 'it supersedes the resolved flag');
select is(pg_temp.fh(203, 1), (select v from res where k = 'h203'), 'the resolved flag is unchanged');
-- D: a resolved flag and a recalculation that gives the same variance raise nothing
select pg_temp.who('');
select pg_temp.mkshift(204, 'f4', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(204), 500)$$, 'shift 204 closes with counted 500');
reset role;
select pg_temp.who('');
set local role authenticated;
select pg_temp.who('a1');
select lives_ok($$select public.resolve_flag(pg_temp.fid(204, 1), 'checked')$$, 'the Admin resolves flag 1 of shift 204');
reset role;
select pg_temp.who('');
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(204)) r), '(0,500,0,0,f)', 'recalculation with no change');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(204), 1, 'no new flag');
-- E: a shift with no flag whose variance becomes non-zero gets its first flag, no supersedes key
select pg_temp.who('');
select pg_temp.mkshift(205, 'f4', '2026-11-14 08:00:00+00', 0);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(205), 0)$$, 'shift 205 closes with counted 0');
reset role;
select pg_temp.who('');
select pg_temp.mksale(205, 205, 'cash', 'f4', '2026-11-14 09:30:00+00');
select pg_temp.mkline(205, 205, 1, 700);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(205)) r), '(700,-700,0,0,t)', 'a late sale of 700 gives variance -700');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(205), 1, 'the first flag is raised');
select is((select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.fdet(205, 1)) k), 'cash_variance,counted_cash,expected_cash', 'it has no supersedes_flag_id key');
-- F: -500 flag, back to 0, then -500 again while the -500 flag is the latest: no new flag
select pg_temp.mksale(206, 97, 'cash', 'd4', '2026-11-20 08:30:00+00');
select pg_temp.mkline(206, 206, 1, 500);
select pg_temp.who('');
select pg_temp.mkshift(206, 'f4', '2026-11-20 08:00:00+00', 500);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(206), 0)$$, 'shift 206 closes with counted 0');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(206)::text || '/' || (pg_temp.fdet(206, 1) -> 'cash_variance')::text, '1/-500', 'variance -500 is flagged');
select pg_temp.mkref(201, 206, 1, 'cash', 'f4', '2026-11-20 09:00:00+00', 206);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(206)) r), '(0,0,0,0,t)', 'a late cash refund of 500 brings the variance to 0');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(206), 1, 'variance 0 raises nothing');
select pg_temp.mksale(207, 206, 'cash', 'f4', '2026-11-20 09:30:00+00');
select pg_temp.mkline(207, 207, 1, 500);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(206)) r), '(500,-500,0,0,t)', 'a late sale of 500 brings it back to -500');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(206), 1, 'back at the latest flag''s variance: no new flag (pinned behaviour)');
select is((select count(*)::int from public.flags where type = 'cash_variance' and reference_id = pg_temp.sid(206) and status = 'open'), 1, 'the one flag is still open');

-- G/H/I: the -500 -> -200 -> -100 cases, moved by late cash refunds (100 each, 3 then 1)
select pg_temp.mksale(300, 97, 'cash', 'd4', '2026-11-30 08:30:00+00');
select pg_temp.mkline(300, 300, 10, 100);
-- G: open -500 -> -200: new superseding flag, old flag unchanged and open
select pg_temp.who('');
select pg_temp.mkshift(301, 'f4', '2026-12-01 08:00:00+00', 500);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(301), 0)$$, 'shift 301 closes with counted 0');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(301)::text || '/' || (pg_temp.fdet(301, 1) -> 'cash_variance')::text, '1/-500', 'variance -500 is flagged');
insert into res values ('h301', pg_temp.fh(301, 1));
select pg_temp.mkref(301, 300, 3, 'cash', 'f4', '2026-12-01 09:00:00+00', 301);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(301)) r), '(200,-200,0,0,t)', 'a late cash refund of 300 moves the variance to -200');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(301), 2, 'open -500 then -200: two flags');
select is(pg_temp.fst(301, 2), 'open/shift/true', 'the new flag is open, for the shift');
select is(pg_temp.fdet(301, 2), jsonb_build_object('counted_cash', 0, 'expected_cash', 200, 'cash_variance', -200, 'supersedes_flag_id', pg_temp.fid(301, 1)), 'the new flag shows -200 and supersedes the -500 flag');
select is(pg_temp.fh(301, 1), (select v from res where k = 'h301'), 'the -500 flag is byte-for-byte unchanged');
select is(pg_temp.fst(301, 1), 'open/shift/true', 'the -500 flag is still open');
-- H: resolved -500 -> -200: new open flag pointing at the resolved one
select pg_temp.who('');
select pg_temp.mkshift(302, 'f4', '2026-12-02 08:00:00+00', 500);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(302), 0)$$, 'shift 302 closes with counted 0');
reset role;
select pg_temp.who('');
set local role authenticated;
select pg_temp.who('a1');
select lives_ok($$select public.resolve_flag(pg_temp.fid(302, 1), 'checked')$$, 'the Admin resolves flag 1 of shift 302');
reset role;
select pg_temp.who('');
insert into res values ('h302', pg_temp.fh(302, 1));
select pg_temp.mkref(302, 300, 3, 'cash', 'f4', '2026-12-02 09:00:00+00', 302);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(302)) r), '(200,-200,0,0,t)', 'a late cash refund of 300 moves the variance to -200');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(302), 2, 'resolved -500 then -200: two flags');
select is(pg_temp.fst(302, 2), 'open/shift/true', 'the new flag is open');
select is(pg_temp.fdet(302, 2) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(302, 1)), 'it points at the resolved flag');
select is(pg_temp.fdet(302, 2) -> 'cash_variance', '-200'::jsonb, 'it shows -200');
select is(pg_temp.fh(302, 1), (select v from res where k = 'h302'), 'the resolved flag is unchanged');
-- I: chain -500, -200, -100
select pg_temp.who('');
select pg_temp.mkshift(303, 'f4', '2026-12-03 08:00:00+00', 500);
set local role authenticated;
select pg_temp.who('f4');
select lives_ok($$select * from public.close_shift(pg_temp.sid(303), 0)$$, 'shift 303 closes with counted 0');
reset role;
select pg_temp.who('');
select pg_temp.mkref(303, 300, 3, 'cash', 'f4', '2026-12-03 09:00:00+00', 303);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(303)) r), '(200,-200,0,0,t)', 'variance -200');
reset role;
select pg_temp.who('');
select pg_temp.mkref(304, 300, 1, 'cash', 'f4', '2026-12-03 09:30:00+00', 303);
set local role authenticated;
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sid(303)) r), '(100,-100,0,0,t)', 'variance -100');
reset role;
select pg_temp.who('');
select is(pg_temp.nflags(303), 3, 'three flags');
select is((select string_agg((pg_temp.fdet(303, k) -> 'cash_variance')::text, ',' order by k) from generate_series(1, 3) k), '-500,-200,-100', 'the flags hold -500, -200, -100 in order');
select is(pg_temp.fdet(303, 3) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(303, 2)), 'the third points at the second');
select is(pg_temp.fdet(303, 2) -> 'supersedes_flag_id', to_jsonb(pg_temp.fid(303, 1)), 'the second points at the first');
select is(pg_temp.fdet(303, 1) ? 'supersedes_flag_id', false, 'the first has no supersedes_flag_id');

-- Immutability: every caller, even the table owner. Open shift 62, closed shift 11.
create function pg_temp.imm(lbl text) returns setof text language plpgsql as $$
begin
  return next throws_ok($q$delete from public.shifts where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': delete of an open shift fails');
  return next throws_ok($q$delete from public.shifts where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': delete of a closed shift fails');
  -- Since #107 sales references shifts, so a plain truncate is refused by Postgres (0A000)
  -- before any trigger runs; with cascade the append-only triggers decide (23000).
  return next throws_ok($q$truncate public.shifts cascade$q$, '23000', null, lbl || ': truncate fails');
  return next throws_ok($q$truncate public.shifts$q$, '0A000', null, lbl || ': plain truncate fails (foreign key from sales)');
  return next throws_ok($q$update public.shifts set id = gen_random_uuid() where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': update of id fails');
  return next throws_ok($q$update public.shifts set cashier_id = pg_temp.uid('c2') where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': update of cashier_id fails');
  return next throws_ok($q$update public.shifts set opened_at = opened_at + interval '1 minute' where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': update of opened_at fails');
  return next throws_ok($q$update public.shifts set opening_float = 1 where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': update of opening_float fails');
  return next throws_ok($q$update public.shifts set created_at = '2000-01-01' where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': update of created_at fails');
  return next throws_ok($q$update public.shifts set closed_at = closed_at + interval '1 minute' where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': update of closed_at on a closed shift fails');
  return next throws_ok($q$update public.shifts set counted_cash = 1 where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': update of counted_cash on a closed shift fails');
  return next throws_ok($q$update public.shifts set closed_at = null, counted_cash = null, expected_cash = null, cash_variance = null, card_total = null, mobile_money_total = null where id = pg_temp.sid(11)$q$, '23000', null, lbl || ': reopening a shift fails');
  return next throws_ok($q$update public.shifts set expected_cash = 1 where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': a non-closing update of an open shift fails');
  return next throws_ok($q$update public.shifts set id = id where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': a no-op update of an open shift fails');
  return next throws_ok($q$update public.shifts set closed_at = '2027-01-01' where id = pg_temp.sid(62)$q$, '23000', null, lbl || ': closing without the results fails');
  return;
end $$;
select pg_temp.who('a1');
select * from pg_temp.imm('admin');
select pg_temp.who('b1');
select * from pg_temp.imm('buyer');
select pg_temp.who('c1');
select * from pg_temp.imm('cashier');
select pg_temp.who('anon');
select * from pg_temp.imm('anonymous');
select pg_temp.who('d1');
select * from pg_temp.imm('signed-in user with no role');
select pg_temp.who('');
select * from pg_temp.imm('table owner with no claims');
set local session_replication_role = replica;
select * from pg_temp.imm('replica role, owner');
set local session_replication_role = origin;
select is(pg_temp.col(62, 'closed_at'), '-', 'the open shift 62 is still open and unchanged');
-- Allowed shapes
select lives_ok($$update public.shifts set expected_cash = expected_cash, cash_variance = cash_variance, card_total = card_total, mobile_money_total = mobile_money_total, recalculated_at = now() where id = pg_temp.sid(11)$$, 'on a closed shift the four results and recalculated_at may change');
select lives_ok($$update public.shifts set closed_at = '2027-01-01', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0, mobile_money_total = 0 where id = pg_temp.sid(62)$$, 'open to closed with the six result columns is allowed');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.shifts'::regclass and not tgisinternal and tgenabled <> 'A'), 0, 'every trigger on shifts is enabled always');

-- Access
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name = 'shifts' and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'INSERT'))), 0, 'anon holds no privilege on shifts and authenticated only insert (#16)');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = 'public.shifts'::regclass), true, 'row-level security is enabled (not forced) on shifts');
select is((select array_agg(policyname::text) from pg_policies where schemaname = 'public' and tablename = 'shifts'), array['shifts_insert_cashier'], 'the only policy on shifts is the Cashier insert policy (#16)');
select is((select has_table_privilege('anon', 'public.flags', 'select')), false, 'flags stays revoked from anon (authenticated reads it through the Admin policy only, #16)');
select is((select reloptions::text from pg_class where oid = 'public.my_shifts'::regclass), '{security_barrier=true}', 'my_shifts is a security_barrier view');
select is((select reloptions::text from pg_class where oid = 'public.admin_shifts'::regclass), '{security_barrier=true}', 'admin_shifts is a security_barrier view');
select is((select has_table_privilege('authenticated', 'public.my_shifts', 'select') and has_table_privilege('authenticated', 'public.admin_shifts', 'select')), true, 'authenticated can select both views');
select is((select has_table_privilege('anon', 'public.my_shifts', 'select') or has_table_privilege('anon', 'public.admin_shifts', 'select') or has_table_privilege('authenticated', 'public.my_shifts', 'insert') or has_table_privilege('authenticated', 'public.admin_shifts', 'update')), false, 'anon has no access; authenticated can only select');
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name in ('my_shifts', 'admin_shifts') and grantee = 'PUBLIC'), 0, 'public has no privilege on the views');
select is((select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'admin_shifts'), (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'shifts'), 'admin_shifts has every column of shifts');
create temp table totals as select count(*)::int as n from public.shifts;
grant all on totals to public;
set local role authenticated;
select pg_temp.who('a1');
select throws_ok($$select * from public.shifts$$, '42501', null, 'admin cannot select shifts');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (gen_random_uuid(), pg_temp.uid('a1'), now(), 0)$$, '42501', null, 'admin cannot insert into shifts');
select throws_ok($$update public.shifts set opening_float = 1$$, '42501', null, 'admin cannot update shifts');
select throws_ok($$delete from public.shifts$$, '42501', null, 'admin cannot delete from shifts');
select is((select count(*)::int from public.admin_shifts), (select n from totals), 'admin_shifts returns every row to an active Admin');
select is((select count(*)::int from public.admin_shifts where expected_cash is not null and card_total is not null), (select count(*)::int from public.admin_shifts where closed_at is not null), 'the Admin reads the hidden columns of closed shifts');
select pg_temp.who('c1');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (gen_random_uuid(), pg_temp.uid('c1'), now(), 0)$$, '42501', null, 'cashier cannot insert into shifts');
select throws_ok($$update public.shifts set opening_float = 1$$, '42501', null, 'cashier cannot update shifts');
select throws_ok($$delete from public.shifts$$, '42501', null, 'cashier cannot delete from shifts');
select is((select count(*)::int from public.admin_shifts), 0, 'admin_shifts returns no rows to a Cashier');
select pg_temp.who('b1');
select is((select count(*)::int from public.admin_shifts), 0, 'admin_shifts returns no rows to a Buyer');
select is((select count(*)::int from public.my_shifts), 0, 'a Buyer has no shifts in my_shifts');
select pg_temp.who('d1');
select is((select count(*)::int from public.admin_shifts), 0, 'admin_shifts returns no rows to a user with no role');
select pg_temp.who('a2');
select is((select count(*)::int from public.admin_shifts), 0, 'admin_shifts returns no rows to an inactive Admin');
select pg_temp.who('c2');
select is((select count(*)::int from public.my_shifts), 1, 'c2 sees only their own shift');
reset role;
set local role anon;
select pg_temp.who('anon');
select throws_ok($$select * from public.admin_shifts$$, '42501', null, 'anonymous cannot read admin_shifts');
select throws_ok($$select * from public.my_shifts$$, '42501', null, 'anonymous cannot read my_shifts');
select throws_ok($$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (gen_random_uuid(), pg_temp.uid('c1'), now(), 0)$$, '42501', null, 'anon cannot insert into shifts');
reset role;
select pg_temp.who('');

select * from finish();
rollback;
