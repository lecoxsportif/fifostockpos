begin;
select plan(86);

-- Shift rules on refunds (issue #112): a refund has a server-set shift_id (the shift of the sale
-- it refunds), a Cashier's refund is accepted only if that shift was open at the refund's
-- device_time (23514, both bounds inclusive), and shift_totals attributes refunds by shift_id.
-- Fixtures are made as the postgres superuser (the service key); the cashier cases run as a
-- signed-in Cashier with the real grants and policies of #16, where a Cashier has no select on
-- shifts or sales (so the trigger has to be security definer).
--
-- Cashiers: c1 has closed shift 2 (T1) and open shift 1 (S1); c2 has open shift 6; c3 has shift 3
-- (opened and closed at 08:00); c4 has shift 4 (closed by close_shift); c5 has closed shift 5 and
-- no open one; c6 has open shift 7 (float 10000) and an earlier closed shift 8; c7 has open
-- shift 9. a1 is an Admin, a2 an inactive Admin, b1 a Buyer, d1 has no role.
alter default privileges for role postgres grant execute on functions to public;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'cashier3@example.com'),
  ('00000000-0000-0000-0000-0000000000c4', 'cashier4@example.com'),
  ('00000000-0000-0000-0000-0000000000c5', 'cashier5@example.com'),
  ('00000000-0000-0000-0000-0000000000c6', 'cashier6@example.com'),
  ('00000000-0000-0000-0000-0000000000c7', 'cashier7@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c[1-7]$';

create function pg_temp.sh(n int) returns uuid language sql as $$ select ('d1120000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.sa(n int) returns uuid language sql as $$ select ('a1120000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.li(n int) returns uuid language sql as $$ select ('b1120000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.rid(n int) returns uuid language sql as $$ select ('e1120000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.who(u text) returns void language sql as $$
  select set_config('request.jwt.claims', case u when '' then '' else '{"sub":"00000000-0000-0000-0000-0000000000' || u || '","role":"authenticated"}' end, true) $$;
-- A refund of one unit the way a client sends it (the seven columns of #14), re-sendable.
create function pg_temp.rf(r int, l int, dt text, m text default 'cash') returns void language sql as $$
  insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values (pg_temp.rid(r), pg_temp.li(l), 1, 'damaged', m::public.payment_method,
    coalesce(auth.uid(), '00000000-0000-0000-0000-0000000000c1'), dt::timestamptz)
  on conflict (id) do nothing $$;
create function pg_temp.shift_of(r int) returns text language sql as $$
  select coalesce(shift_id::text, 'null') from public.refunds where id = pg_temp.rid(r) $$;
-- Everything a refund could change, for 'nothing changed' checks.
create function pg_temp.snap() returns text language sql as $$
  select (select count(*) from public.refunds) || '/' || (select count(*) from public.refund_allocations) || '/'
    || (select count(*) from public.flags where type = 'refund') || '/'
    || (select quantity_remaining from public.inventory_batches where id = '30000000-0000-0000-0001-000000000001') $$;
create temp table snaps (k text primary key, v text);
grant all on snaps to public;
create function pg_temp.save(k text) returns void language sql as $$ insert into snaps values (k, pg_temp.snap()) $$;
create function pg_temp.same(k text) returns boolean language sql as $$ select pg_temp.snap() = (select v from snaps where snaps.k = same.k) $$;

insert into public.items (id, name, unit) values ('10000000-0000-0000-0001-000000000001', 'Item 1', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
values ('30000000-0000-0000-0001-000000000001', '10000000-0000-0000-0001-000000000001', 400, 500, 1000, 1000, 'active', '2026-01-01 00:00:00+00');

-- Shifts. c1's closed shift 2 comes first (one open shift per cashier).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values
  (pg_temp.sh(2), '00000000-0000-0000-0000-0000000000c1', '2026-11-13 08:00:00+00', 0),
  (pg_temp.sh(3), '00000000-0000-0000-0000-0000000000c3', '2026-11-14 08:00:00+00', 0),
  (pg_temp.sh(5), '00000000-0000-0000-0000-0000000000c5', '2026-11-13 08:00:00+00', 0),
  (pg_temp.sh(8), '00000000-0000-0000-0000-0000000000c6', '2026-11-10 08:00:00+00', 0);
update public.shifts set closed_at = '2026-11-13 12:00:00+00', counted_cash = 0, expected_cash = 0,
  cash_variance = 0, card_total = 0, mobile_money_total = 0 where id in (pg_temp.sh(2), pg_temp.sh(5));
update public.shifts set closed_at = '2026-11-14 08:00:00+00', counted_cash = 0, expected_cash = 0,
  cash_variance = 0, card_total = 0, mobile_money_total = 0 where id = pg_temp.sh(3);
update public.shifts set closed_at = '2026-11-11 08:00:00+00', counted_cash = 0, expected_cash = 0,
  cash_variance = 0, card_total = 0, mobile_money_total = 0 where id = pg_temp.sh(8);
insert into public.shifts (id, cashier_id, opened_at, opening_float) values
  (pg_temp.sh(1), '00000000-0000-0000-0000-0000000000c1', '2026-11-14 08:00:00+00', 0),
  (pg_temp.sh(4), '00000000-0000-0000-0000-0000000000c4', '2026-11-14 08:00:00+00', 0),
  (pg_temp.sh(6), '00000000-0000-0000-0000-0000000000c2', '2026-11-14 08:00:00+00', 0),
  (pg_temp.sh(7), '00000000-0000-0000-0000-0000000000c6', '2026-11-14 08:00:00+00', 10000),
  (pg_temp.sh(9), '00000000-0000-0000-0000-0000000000c7', '2026-11-14 08:00:00+00', 0);

-- Sales (price 500 per unit) and their lines. Lines 1 to 6 hold 10 units, lines 7 to 10 hold 4.
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values
  (pg_temp.sa(1), '00000000-0000-0000-0000-0000000000c1', pg_temp.sh(1), '2026-11-14 09:00:00+00', 'cash'),
  (pg_temp.sa(2), '00000000-0000-0000-0000-0000000000c1', pg_temp.sh(2), '2026-11-13 09:00:00+00', 'cash'),
  (pg_temp.sa(3), '00000000-0000-0000-0000-0000000000c3', pg_temp.sh(3), '2026-11-14 08:00:00+00', 'cash'),
  (pg_temp.sa(4), '00000000-0000-0000-0000-0000000000c4', pg_temp.sh(4), '2026-11-14 09:00:00+00', 'cash'),
  (pg_temp.sa(5), '00000000-0000-0000-0000-0000000000c5', pg_temp.sh(5), '2026-11-13 09:00:00+00', 'cash'),
  (pg_temp.sa(6), '00000000-0000-0000-0000-0000000000c2', pg_temp.sh(6), '2026-11-14 09:00:00+00', 'cash'),
  (pg_temp.sa(7), '00000000-0000-0000-0000-0000000000c6', pg_temp.sh(7), '2026-11-14 09:00:00+00', 'cash'),
  (pg_temp.sa(8), '00000000-0000-0000-0000-0000000000c6', pg_temp.sh(7), '2026-11-14 09:00:00+00', 'card'),
  (pg_temp.sa(9), '00000000-0000-0000-0000-0000000000c6', pg_temp.sh(7), '2026-11-14 09:00:00+00', 'mobile_money'),
  (pg_temp.sa(10), '00000000-0000-0000-0000-0000000000c7', pg_temp.sh(9), '2026-11-14 09:00:00+00', 'card');
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
select pg_temp.li(n), pg_temp.sa(n), '10000000-0000-0000-0001-000000000001', case when n >= 7 then 4 else 10 end, 500
from generate_series(1, 10) n;

-- c4 closes shift 4 for real (server time); keep its closed_at for the boundary cases.
set local role authenticated;
select pg_temp.who('c4');
select lives_ok($$select * from public.close_shift(pg_temp.sh(4), 0)$$, 'c4 closes shift 4 with close_shift');
reset role;
select pg_temp.who('');
create temp table kc as select closed_at from public.shifts where id = pg_temp.sh(4);
grant select on kc to public;

-- Column and constraint
select col_type_is('public', 'refunds', 'shift_id', 'uuid', 'refunds.shift_id is uuid');
select col_is_null('public', 'refunds', 'shift_id', 'refunds.shift_id is nullable');
select is((select count(*)::int from pg_constraint where conrelid = 'public.refunds'::regclass and contype = 'f'
    and confrelid = 'public.shifts'::regclass and confdeltype = 'r'
    and conkey = array[(select attnum from pg_attribute where attrelid = 'public.refunds'::regclass and attname = 'shift_id')]),
  1, 'refunds.shift_id has a foreign key to shifts, on delete restrict');
select has_index('public', 'refunds', 'refunds_shift_id_idx', array['shift_id'], 'index on refunds (shift_id)');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id) values (pg_temp.rid(900), pg_temp.li(1), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 09:00:00+00', 'd1120000-0000-0000-0000-0000000000ff')$$,
  '23503', null, 'service key: a shift_id that is not in shifts fails 23503');
select is((select has_column_privilege('authenticated', 'public.refunds', 'shift_id', 'insert')), false, 'shift_id is not in the insert grant of authenticated');
select is((select has_column_privilege('authenticated', 'public.refunds', 'device_time', 'insert')), true, 'the seven columns of today are still granted (device_time)');

-- Grant: naming shift_id fails 42501 for a Cashier and an Admin; a normal insert works
select pg_temp.save('grant');
set local role authenticated;
select pg_temp.who('c1');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id) values (pg_temp.rid(901), pg_temp.li(1), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 09:00:00+00', pg_temp.sh(1))$$,
  '42501', null, 'a Cashier insert that names shift_id fails 42501 (permission denied for column)');
select pg_temp.who('a1');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id) values (pg_temp.rid(902), pg_temp.li(1), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000a1', '2026-11-14 09:00:00+00', pg_temp.sh(1))$$,
  '42501', null, 'an Admin insert that names shift_id fails 42501 (permission denied for column)');
select pg_temp.who('c1');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(1), pg_temp.li(1), 1, 'damaged', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 09:00:00+00')$$,
  'a normal insert (the seven columns) by the cashier on their open shift succeeds');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(1), pg_temp.sh(1)::text, 'the stored shift_id is the sale''s shift (S1)');
select is((select count(*)::int from public.refunds where id in (pg_temp.rid(901), pg_temp.rid(902))), 0, 'the refused inserts created no row');

-- Cashier, shift open (c1, S1 opened 08:00, still open)
set local role authenticated;
select pg_temp.who('c1');
select lives_ok($$select pg_temp.rf(2, 1, '2026-11-14 08:00:00+00')$$, 'open shift: device_time exactly opened_at succeeds');
select lives_ok($$select pg_temp.rf(3, 1, '2026-11-15 08:00:00+00')$$, 'open shift: device_time a day after opened_at succeeds');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(2) || '/' || pg_temp.shift_of(3), pg_temp.sh(1)::text || '/' || pg_temp.sh(1)::text, 'both are stored on S1');
select pg_temp.save('open_before');
set local role authenticated;
select pg_temp.who('c1');
select throws_ok($$select pg_temp.rf(4, 1, '2026-11-14 07:59:59+00')$$, '23514', null, 'open shift: one second before opened_at fails 23514');
reset role;
select pg_temp.who('');
select ok(pg_temp.same('open_before'), 'the rejected refund created no refund, flag, allocation or stock change');
select is((select count(*)::int from public.refunds where id = pg_temp.rid(4)), 0, 'no refund row for the rejected one');

-- A client cannot choose the shift: a shift_id sent as the table owner posing as a cashier is overwritten
select pg_temp.who('c1');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id) values (pg_temp.rid(5), pg_temp.li(1), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 09:00:00+00', pg_temp.sh(2))$$,
  'a shift_id naming another shift is accepted as a value to ignore (owner posing as the cashier)');
select pg_temp.who('');
select is(pg_temp.shift_of(5), pg_temp.sh(1)::text, 'the stored shift_id is the sale''s shift, not the one the client named');
select is((select count(*)::int from public.refunds where sale_line_id = pg_temp.li(1) and shift_id is distinct from pg_temp.sh(1)), 0, 'every refund of a line of S1 is on S1');

-- Cashier, shift closed (c4, shift 4 closed by close_shift)
set local role authenticated;
select pg_temp.who('c4');
select lives_ok($$select pg_temp.rf(10, 4, '2026-11-14 09:00:00+00')$$, 'offline path: a refund made inside the shift and synced after close_shift succeeds');
select lives_ok($$select pg_temp.rf(11, 4, (select closed_at::text from kc))$$, 'closed shift: device_time exactly closed_at succeeds');
select lives_ok($$select pg_temp.rf(12, 4, '2026-11-14 08:00:00+00')$$, 'closed shift: device_time exactly opened_at succeeds');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(10) || '/' || pg_temp.shift_of(11) || '/' || pg_temp.shift_of(12), pg_temp.sh(4)::text || '/' || pg_temp.sh(4)::text || '/' || pg_temp.sh(4)::text, 'all three are stored on shift 4');
select pg_temp.save('closed_before');
set local role authenticated;
select pg_temp.who('c4');
select throws_ok($$select pg_temp.rf(13, 4, (select (closed_at + interval '1 second')::text from kc))$$, '23514', null, 'closed shift: one second after closed_at fails 23514');
select throws_ok($$select pg_temp.rf(14, 4, '2026-11-14 07:59:59+00')$$, '23514', null, 'closed shift: one second before opened_at fails 23514');
reset role;
select pg_temp.who('');
select ok(pg_temp.same('closed_before'), 'the rejected refunds created no refund, flag, allocation or stock change');

-- Shift opened and closed in the same instant (c3, shift 3, 08:00)
set local role authenticated;
select pg_temp.who('c3');
select lives_ok($$select pg_temp.rf(20, 3, '2026-11-14 08:00:00+00')$$, 'zero-length shift: the exact instant succeeds');
select throws_ok($$select pg_temp.rf(21, 3, '2026-11-14 07:59:59+00')$$, '23514', null, 'zero-length shift: one second before fails 23514');
select throws_ok($$select pg_temp.rf(22, 3, '2026-11-14 08:00:01+00')$$, '23514', null, 'zero-length shift: one second after fails 23514');
reset role;
select pg_temp.who('');

-- Earlier shift: c1 has closed shift 2 (T1, 08:00 to 12:00 on 11-13) and open shift 1
set local role authenticated;
select pg_temp.who('c1');
select lives_ok($$select pg_temp.rf(30, 2, '2026-11-13 10:00:00+00')$$, 'a refund of closed shift T1''s line with device_time inside T1 succeeds (offline path)');
reset role;
select pg_temp.who('');
select pg_temp.save('earlier_before');
set local role authenticated;
select pg_temp.who('c1');
select throws_ok($$select pg_temp.rf(31, 2, now()::text)$$, '23514', null, 'a refund of T1''s line with device_time now (inside S1, outside T1) fails 23514');
select lives_ok($$select pg_temp.rf(32, 1, now()::text)$$, 'a refund of S1''s own line with device_time now succeeds');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(30) || '/' || pg_temp.shift_of(32), pg_temp.sh(2)::text || '/' || pg_temp.sh(1)::text, 'each refund is on the shift of its sale');
select is((select count(*)::int from public.refunds where id = pg_temp.rid(31)), 0, 'the rejected refund of the earlier shift created no row');

-- No open shift at all (c5: closed shift 5 only)
select pg_temp.save('none_before');
set local role authenticated;
select pg_temp.who('c5');
select throws_ok($$select pg_temp.rf(40, 5, now()::text)$$, '23514', null, 'no open shift: a refund of the closed shift''s line with device_time now fails 23514');
reset role;
select pg_temp.who('');
select ok(pg_temp.same('none_before'), 'nothing was created for it (no refund, flag, allocation, stock change)');

-- Other callers: Admin
set local role authenticated;
select pg_temp.who('a1');
select lives_ok($$select pg_temp.rf(50, 6, '2020-01-01 00:00:00+00')$$, 'Admin refunds a line of another cashier''s open-shift sale at any device_time');
select lives_ok($$select pg_temp.rf(51, 2, '2030-01-01 00:00:00+00')$$, 'Admin refunds a line of a closed shift''s sale at any device_time');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(50) || '/' || pg_temp.shift_of(51), 'null/null', 'Admin refunds carry no shift');
select is((select string_agg(cashier_id::text, ',' order by id) from public.refunds where id in (pg_temp.rid(50), pg_temp.rid(51))), '00000000-0000-0000-0000-0000000000a1,00000000-0000-0000-0000-0000000000a1', 'cashier_id of an Admin refund is the Admin');

-- Other callers: service key
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(60), pg_temp.li(2), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', '2030-01-01 00:00:00+00')$$,
  'service key: shift_id omitted, closed shift, any device_time, no shift error');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, shift_id) values (pg_temp.rid(61), pg_temp.li(6), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c2', '2020-01-01 00:00:00+00', pg_temp.sh(2))$$,
  'service key: an existing shift_id (not the sale''s, device_time outside it) is accepted');
select is(pg_temp.shift_of(60) || '/' || pg_temp.shift_of(61), 'null/' || pg_temp.sh(2)::text, 'service key: null stored when omitted, the given shift stored otherwise');

-- Authorization is unchanged and still comes first
select pg_temp.save('auth_before');
set local role authenticated;
select pg_temp.who('c2');
select throws_ok($$select pg_temp.rf(70, 1, '2020-01-01 00:00:00+00')$$, '42501', null, 'cashier B refunding a line of A''s sale fails 42501, not 23514 (device_time is outside the window too)');
select pg_temp.who('b1');
select throws_ok($$select pg_temp.rf(71, 1, '2026-11-14 09:00:00+00')$$, '42501', null, 'a Buyer fails 42501');
select pg_temp.who('a2');
select throws_ok($$select pg_temp.rf(72, 1, '2026-11-14 09:00:00+00')$$, '42501', null, 'an inactive Admin fails 42501');
select pg_temp.who('d1');
select throws_ok($$select pg_temp.rf(73, 1, '2026-11-14 09:00:00+00')$$, '42501', null, 'a user without a role fails 42501');
reset role;
select pg_temp.who('c1');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(74), 'b1120000-0000-0000-0000-0000000000ee', 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$,
  '23503', null, 'an unknown sale_line_id fails 23503 (as the table owner: for an authenticated cashier the policy answers first)');
select pg_temp.who('');
select ok(pg_temp.same('auth_before'), 'the rejected refunds created nothing');

-- Idempotency: re-sends of existing refund ids
select pg_temp.save('resend_before');
create temp table resend_row as select md5(to_jsonb(r)::text) as h from public.refunds r where r.id = pg_temp.rid(11);
grant select on resend_row to public;
set local role authenticated;
select pg_temp.who('c4');
select lives_ok($$select pg_temp.rf(11, 4, '2030-01-01 00:00:00+00')$$, 'the owner re-sending a refund on a closed shift with a device_time now outside the window raises no error');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(11), pg_temp.li(4), 1, 'other', 'card', '00000000-0000-0000-0000-0000000000c4', '2020-01-01 00:00:00+00') on conflict (id) do nothing$$, 'a re-send with other content raises no error either');
select pg_temp.who('c1');
select lives_ok($$select pg_temp.rf(2, 1, '2020-01-01 00:00:00+00')$$, 'the owner re-sending an open-shift refund with a device_time before opened_at raises no error');
select pg_temp.who('c2');
select throws_ok($$select pg_temp.rf(11, 4, '2026-11-14 09:00:00+00')$$, '42501', null, 'a re-send by another signed-in cashier of an existing refund id still fails 42501');
reset role;
select pg_temp.who('');
select ok(pg_temp.same('resend_before'), 're-sends created no second refund, allocation, flag or stock change');
select is((select md5(to_jsonb(r)::text) from public.refunds r where r.id = pg_temp.rid(11)), (select h from resend_row), 'the stored refund, shift_id included, is unchanged');

-- Totals. Shift 7 (c6, float 10000): cash sale 2000, card sale 2000, Mobile Money sale 2000.
select is((select t::text from public.shift_totals(pg_temp.sh(7)) t), '(12000,2000,2000)', 'shift 7 totals before any refund');
set local role authenticated;
select pg_temp.who('c6');
select lives_ok($$select pg_temp.rf(80, 7, now()::text)$$, 'c6: cash refund of a line of shift 7 (500)');
select lives_ok($$select pg_temp.rf(81, 8, now()::text, 'card')$$, 'c6: card refund of a line of shift 7 (500)');
select lives_ok($$select pg_temp.rf(82, 9, now()::text, 'mobile_money')$$, 'c6: Mobile Money refund of a line of shift 7 (500)');
reset role;
select pg_temp.who('');
select is((select t::text from public.shift_totals(pg_temp.sh(7)) t), '(11500,1500,1500)', 'a cash refund counts in expected_cash only, card and Mobile Money refunds reduce their own totals');
select is((select t::text from public.shift_totals(pg_temp.sh(8)) t), '(0,0,0)', 'c6''s other (earlier) shift ignores the refunds');
select pg_temp.who('a1');
select lives_ok($$select pg_temp.rf(83, 7, now()::text)$$, 'Admin refund of a line of shift 7 (shift_id null)');
select pg_temp.who('');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(84), pg_temp.li(7), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c6', now())$$, 'service-key refund of a line of shift 7 without a shift');
select is((select t::text from public.shift_totals(pg_temp.sh(7)) t), '(11500,1500,1500)', 'refunds with a null shift_id (Admin, service key) count in no shift, even of the same cashier at the same time');
select is((select t::text from public.shift_totals(pg_temp.sh(2)) t), '(4000,0,0)', 'shift 2: cash sale 5000 minus refund 30 and the service-key refund 61 given shift 2 (500 each); the null refunds of its line (51, 60) count nowhere');
select is((select t::text from public.shift_totals(pg_temp.sh(1)) t), '(2500,0,0)', 'shift 1: cash sale 5000 minus its five refunds of 500 (1, 2, 3, 5 and 32); the refund of T1''s line is not charged to it');
-- A refund larger than the sales stays negative: shift 9 (c7) has only a card sale of 2000.
set local role authenticated;
select pg_temp.who('c7');
select lives_ok($$select pg_temp.rf(85, 10, now()::text)$$, 'c7: cash refund of a card-sold line (500)');
reset role;
select pg_temp.who('');
select is((select t::text from public.shift_totals(pg_temp.sh(9)) t), '(-500,2000,0)', 'a cash refund larger than the cash sales gives a negative stored number');
-- close_shift includes the refunds made before the close; a late refund changes it only after recalculate_shift
set local role authenticated;
select pg_temp.who('c6');
select lives_ok($$select * from public.close_shift(pg_temp.sh(7), 11500)$$, 'c6 closes shift 7 counting 11500');
reset role;
select pg_temp.who('');
select is((select expected_cash::text || '/' || card_total::text || '/' || mobile_money_total::text || '/' || cash_variance::text from public.shifts where id = pg_temp.sh(7)), '11500/1500/1500/0', 'close_shift includes the refunds made before the close (variance 0)');
set local role authenticated;
select pg_temp.who('c6');
select lives_ok($$select pg_temp.rf(86, 7, now()::text)$$, 'late sync: a cash refund made inside shift 7 reaches the server after close_shift');
reset role;
select pg_temp.who('');
select is(pg_temp.shift_of(86), pg_temp.sh(7)::text, 'the late refund is attributed to its original shift 7');
select is((select expected_cash::text || '/' || coalesce(recalculated_at::text, 'null') from public.shifts where id = pg_temp.sh(7)), '11500/null', 'the stored totals of the closed shift do not change by themselves');
select pg_temp.who('a1');
select is((select r::text from public.recalculate_shift(pg_temp.sh(7)) r), '(11000,500,1500,1500,t)', 'recalculate_shift counts the late refund (changed)');
select pg_temp.who('');
select is((select expected_cash::text from public.shifts where id = pg_temp.sh(7)), '11000', 'expected_cash is now 11000');
select ok((select recalculated_at is not null from public.shifts where id = pg_temp.sh(7)), 'recalculated_at is set');

-- Enforcement
select is((select count(*)::int from pg_trigger where tgrelid = 'public.refunds'::regclass and tgname = 'refunds_before_insert'
    and not tgisinternal and (tgtype & 1) = 1 and (tgtype & 2) = 2 and (tgtype & 4) = 4 and tgenabled = 'A'),
  1, 'refunds_before_insert is a row-level before insert trigger on refunds, enabled always');
select is((select prosecdef from pg_proc where oid = 'public.refunds_before_insert()'::regprocedure), true, 'the trigger function is security definer');
select is((select proconfig from pg_proc where oid = 'public.refunds_before_insert()'::regprocedure), array['search_path=""'], 'the trigger function has an empty search_path');
select is((select count(*)::int from unnest(array['public', 'anon', 'authenticated']) r
    where has_function_privilege(case r when 'public' then 0::oid else r::regrole::oid end, 'public.refunds_before_insert()'::regprocedure, 'execute')), 0,
  'execute is revoked from public, anon and authenticated');
select is((select count(*)::int from pg_proc where oid = 'public.refunds_before_insert()'::regprocedure and prosrc ~ 'for share'), 1, 'the trigger reads the shift row for share (so a concurrent close_shift waits or sees the refund)');
select is((select count(*)::int from pg_proc where oid = 'public.shift_totals(uuid)'::regprocedure and prosrc ~ 'r\.shift_id = p_shift_id' and prosrc !~ 'device_time'), 1, 'shift_totals attributes refunds by shift_id and no longer by time');
select is((select count(*)::int from unnest(array['public', 'anon', 'authenticated']) r
    where has_function_privilege(case r when 'public' then 0::oid else r::regrole::oid end, 'public.shift_totals(uuid)'::regprocedure, 'execute')), 0,
  'execute on shift_totals is still revoked from public, anon and authenticated');

select * from finish();
rollback;
