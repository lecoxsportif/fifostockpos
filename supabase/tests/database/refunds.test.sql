begin;
select plan(265);

-- The security migration (#16) removes the PUBLIC execute default on new functions, so the
-- temporary helpers below must be granted back to be callable after `set local role`.
alter default privileges for role postgres grant execute on functions to public;

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c2';
-- Sale 1 (cash) and sale 2 (card) belong to cashier c1, on a real open shift (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
-- Sale 3 belongs to cashier c2 on a closed shift (#112), for the shift rule cases below.
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c2', '2026-10-01 00:00:00+00', 0);
update public.shifts set closed_at = '2026-10-02 00:00:00+00', counted_cash = 0, expected_cash = 0, cash_variance = 0, card_total = 0, mobile_money_total = 0 where id = 'c0000000-0000-0000-0000-000000000002';
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values
  ('a0000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000c2', 'c0000000-0000-0000-0000-000000000002', '2026-10-01 12:00:00+00', 'cash'),
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'cash'),
  ('a0000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'card');

-- Helpers (temporary, postgres only).
create function pg_temp.item_id(n int) returns uuid language sql as $$ select ('10000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.line_id(n int) returns uuid language sql as $$ select ('b0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.rid(n int) returns uuid language sql as $$ select ('e0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(n int, k int) returns uuid language sql as $$ select ('30000000-0000-0000-000' || k || '-' || lpad(n::text, 12, '0'))::uuid $$;
-- Item n with up to three batches A, B, C purchased in that order (0 = no such batch).
-- All are approved, remaining = purchased; A is active, the others queued.
-- Selling prices 500, 550, 600 identify the batches in the helpers below.
create function pg_temp.mkb(n int, qa numeric, qb numeric default 0, qc numeric default 0) returns void language plpgsql as $$
declare q numeric[] := array[qa, qb, qc]; k int;
begin
  insert into public.items (id, name, unit) values (pg_temp.item_id(n), 'Item ' || n, 'tin');
  for k in 1..3 loop
    if q[k] > 0 then
      insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
      values (pg_temp.bid(n, k), pg_temp.item_id(n), 350 + 50 * k, 450 + 50 * k, q[k], q[k], case when k = 1 then 'active' else 'queued' end::public.batch_status, ('2026-01-0' || k || ' 00:00:00+00')::timestamptz);
    end if;
  end loop;
end $$;
-- Sends line l of quantity q on item i the way a client does (sale s, default 1).
create function pg_temp.sell(l int, i int, q numeric, s int default 1) returns void language sql as $$
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line_id(l), ('a0000000-0000-0000-0000-' || lpad(s::text, 12, '0'))::uuid, pg_temp.item_id(i), q, 500)
  on conflict (id) do nothing $$;
-- Sends refund r of quantity q for line l the way a client does.
create function pg_temp.refund(r int, l int, q numeric, m text default 'cash', why text default 'damaged') returns void language sql as $$
  insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values (pg_temp.rid(r), pg_temp.line_id(l), q, why, m::public.payment_method, '00000000-0000-0000-0000-0000000000c1', '2026-11-14 11:00:00+00')
  on conflict (id) do nothing $$;
-- Sets the caller: '' = service key (no user), 'anon' = anonymous, else a user id suffix.
create function pg_temp.who(u text) returns void language sql as $$
  select set_config('request.jwt.claims', case u when '' then '' when 'anon' then '{"role":"anon"}' else '{"sub":"00000000-0000-0000-0000-0000000000' || u || '","role":"authenticated"}' end, true) $$;
-- Batches of item i in FIFO order as 'remaining:status,...'.
create function pg_temp.st(i int) returns text language sql as $$
  select coalesce(string_agg(b.quantity_remaining || ':' || b.status, ',' order by b.approved_at, b.id), '')
  from public.inventory_batches b where b.item_id = pg_temp.item_id(i) $$;
-- What refund r took, newest batch first, oversold last, as 'quantity@selling_price,...'.
create function pg_temp.ra(r int) returns text language sql as $$
  select coalesce(string_agg(x.quantity || '@' || coalesce(b.selling_price::text, 'over'), ',' order by b.approved_at desc nulls last, b.id desc), '')
  from public.refund_allocations x
  left join public.sale_line_allocations sla on sla.id = x.sale_line_allocation_id
  left join public.inventory_batches b on b.id = sla.batch_id
  where x.refund_id = pg_temp.rid(r) $$;
-- Allocations of line l in FIFO order as 'quantity@selling_price,...'.
create function pg_temp.al(l int) returns text language sql as $$
  select coalesce(string_agg(a.quantity || '@' || a.unit_price_expected, ',' order by b.approved_at, b.id), '')
  from public.sale_line_allocations a join public.inventory_batches b on b.id = a.batch_id
  where a.sale_line_id = pg_temp.line_id(l) $$;
-- The quantities of refund r's allocations add up to the refund quantity.
create function pg_temp.inv(r int) returns boolean language sql as $$
  select (select coalesce(sum(x.quantity), 0) from public.refund_allocations x where x.refund_id = pg_temp.rid(r))
    = (select f.quantity from public.refunds f where f.id = pg_temp.rid(r)) $$;
create function pg_temp.n_active(i int) returns int language sql as $$
  select count(*)::int from public.inventory_batches b where b.item_id = pg_temp.item_id(i) and b.status = 'active' $$;
create function pg_temp.flags_of(r int) returns int language sql as $$
  select count(*)::int from public.flags f where f.type = 'refund' and f.reference_type = 'refund' and f.reference_id = pg_temp.rid(r) and f.status = 'open' $$;
create function pg_temp.details(r int) returns text language sql as $$
  select f.details::text from public.flags f where f.type = 'refund' and f.reference_id = pg_temp.rid(r) $$;
-- Everything a refund could change, for 'nothing changed' checks.
create function pg_temp.snap(i int) returns text language sql as $$
  select (select count(*) from public.refunds) || '/' || (select count(*) from public.refund_allocations) || '/'
    || (select count(*) from public.flags where type = 'refund') || '/' || pg_temp.st(i) $$;
create temp table snaps (k text primary key, v text);
grant all on snaps to public;
create function pg_temp.save(k text, i int) returns void language sql as $$ insert into snaps values (k, pg_temp.snap(i)) $$;
create function pg_temp.same(k text, i int) returns boolean language sql as $$ select pg_temp.snap(i) = (select v from snaps where snaps.k = same.k) $$;

select pg_temp.mkb(19, 10, 10);
create temp table bystander as select md5(string_agg(to_jsonb(b)::text, '|' order by b.id)) as h from public.inventory_batches b where b.item_id = pg_temp.item_id(19);

-- Schema
select has_table('public', 'refunds', 'refunds table exists');
select has_table('public', 'refund_allocations', 'refund_allocations table exists');
select has_pk('public', 'refunds', 'refunds has a primary key');
select col_is_pk('public', 'refunds', 'id', 'refunds primary key is id');
select col_type_is('public', 'refunds', 'id', 'uuid', 'refunds.id is uuid');
select col_hasnt_default('public', 'refunds', 'id', 'refunds.id has no default (client supplied)');
select col_type_is('public', 'refunds', 'sale_line_id', 'uuid', 'refunds.sale_line_id is uuid');
select col_not_null('public', 'refunds', 'sale_line_id', 'refunds.sale_line_id is required');
select col_type_is('public', 'refunds', 'quantity', 'numeric', 'refunds.quantity is numeric');
select col_not_null('public', 'refunds', 'quantity', 'refunds.quantity is required');
select col_type_is('public', 'refunds', 'reason', 'text', 'refunds.reason is text');
select col_not_null('public', 'refunds', 'reason', 'refunds.reason is required');
select col_type_is('public', 'refunds', 'refund_method', 'public', 'payment_method', 'refunds.refund_method reuses the payment_method enum');
select col_not_null('public', 'refunds', 'refund_method', 'refunds.refund_method is required');
select col_type_is('public', 'refunds', 'cashier_id', 'uuid', 'refunds.cashier_id is uuid');
select col_not_null('public', 'refunds', 'cashier_id', 'refunds.cashier_id is required');
select col_type_is('public', 'refunds', 'device_time', 'timestamp with time zone', 'refunds.device_time is timestamptz');
select col_not_null('public', 'refunds', 'device_time', 'refunds.device_time is required');
select col_type_is('public', 'refunds', 'created_at', 'timestamp with time zone', 'refunds.created_at is timestamptz');
select col_not_null('public', 'refunds', 'created_at', 'refunds.created_at is required');
select col_has_default('public', 'refunds', 'created_at', 'refunds.created_at has a default');
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'refunds'), 9, 'refunds has exactly 9 columns (shift_id added by #112, no amount)');
select col_is_fk('public', 'refunds', 'sale_line_id', 'refunds.sale_line_id references sale_lines');
select col_is_fk('public', 'refunds', 'cashier_id', 'refunds.cashier_id references profiles');
select is((select string_agg(confdeltype::text, ',') from pg_constraint where conrelid = 'public.refunds'::regclass and contype = 'f'), 'r,r,r', 'all three refunds foreign keys (sale line, cashier, shift) are on delete restrict');
select has_index('public', 'refunds', 'refunds_sale_line_id_idx', array['sale_line_id'], 'index on refunds (sale_line_id)');
select has_index('public', 'refunds', 'refunds_cashier_id_idx', array['cashier_id'], 'index on refunds (cashier_id)');
select col_is_pk('public', 'refund_allocations', 'id', 'refund_allocations primary key is id');
select col_has_default('public', 'refund_allocations', 'id', 'refund_allocations.id has a default');
select col_not_null('public', 'refund_allocations', 'refund_id', 'refund_allocations.refund_id is required');
select col_is_null('public', 'refund_allocations', 'sale_line_allocation_id', 'refund_allocations.sale_line_allocation_id may be null (oversold units)');
select col_type_is('public', 'refund_allocations', 'quantity', 'numeric', 'refund_allocations.quantity is numeric');
select col_not_null('public', 'refund_allocations', 'quantity', 'refund_allocations.quantity is required');
select col_has_default('public', 'refund_allocations', 'created_at', 'refund_allocations.created_at has a default');
select is((select string_agg(confdeltype::text, ',') from pg_constraint where conrelid = 'public.refund_allocations'::regclass and contype = 'f'), 'r,r', 'both refund_allocations foreign keys are on delete restrict');
select is((select count(*)::int from pg_constraint where conrelid = 'public.refund_allocations'::regclass and conname = 'refund_allocations_refund_allocation_key' and contype = 'u'), 1, 'unique (refund_id, sale_line_allocation_id) exists');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'refund_allocations_one_oversold_per_refund' and indexdef like '%WHERE (sale_line_allocation_id IS NULL)%'), 1, 'partial unique index on (refund_id) where the allocation is null exists');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'flags_one_per_refund' and indexdef like '%UNIQUE%' and indexdef like '%WHERE (type = ''refund''%'), 1, 'flags_one_per_refund exists');
select is((select count(*)::int from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'flag_type' and e.enumlabel ilike '%void%'), 0, 'no void flag type exists');
select is((select count(*)::int from information_schema.tables where table_schema = 'public' and table_name ilike '%void%'), 0, 'no void table exists');

-- Fixtures for the scenarios (service key: no user)
select pg_temp.who('');
select pg_temp.mkb(1, 10);
select pg_temp.mkb(2, 10, 10);
select pg_temp.mkb(3, 10, 10);
select pg_temp.mkb(4, 10, 10, 10);
select pg_temp.mkb(5, 10, 10);
select pg_temp.mkb(6, 10);
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values (pg_temp.bid(6, 3), pg_temp.item_id(6), 450, 600, 10, 10, 'queued', null);
select pg_temp.mkb(7, 10, 10, 10);

-- Scenario 1: only A exists and a line of 10 depleted it; refund 4
select pg_temp.sell(1, 1, 10);
select is(pg_temp.st(1), '0:depleted', 'scenario 1: A is depleted by the line of 10');
select pg_temp.refund(1, 1, 4);
select is(pg_temp.st(1), '4:active', 'scenario 1: A has 4 and is active');
select is(pg_temp.ra(1), '4@500', 'scenario 1: the refund took 4 from A');
select ok(pg_temp.inv(1), 'scenario 1: allocations add up to the refund quantity');
select is(pg_temp.flags_of(1), 1, 'scenario 1: one open refund flag');

-- Scenario 2: A depleted, B active (10); refund 4
select pg_temp.sell(2, 2, 10);
select is(pg_temp.st(2), '0:depleted,10:active', 'scenario 2: A depleted, B active with 10');
select pg_temp.refund(2, 2, 4);
select is(pg_temp.st(2), '4:active,10:queued', 'scenario 2: A has 4 and is active, B has 10 and is queued');
select is(pg_temp.n_active(2), 1, 'scenario 2: exactly one active batch');
select pg_temp.sell(3, 2, 5);
select is(pg_temp.al(3), '4@500,1@550', 'scenario 2: the next line of 5 takes 4 from A and 1 from B');
select is(pg_temp.st(2), '0:depleted,9:active', 'scenario 2: then A is depleted and B has 9');

-- Scenario 3 (and 8): line of 14 over A (10) and B (4); refunds of 3 then 11
select pg_temp.sell(4, 3, 14);
select is(pg_temp.st(3), '0:depleted,6:active', 'scenario 3: A depleted, B active with 6');
select pg_temp.refund(3, 4, 3);
select is(pg_temp.ra(3), '3@550', 'scenario 3: the refund of 3 went to B');
select is(pg_temp.st(3), '0:depleted,9:active', 'scenario 3 and 8: B has 9 and stays active, A stays depleted');
select pg_temp.refund(4, 4, 11);
select is(pg_temp.ra(4), '1@550,10@500', 'scenario 3: the refund of 11 returns 1 to B and 10 to A');
select is(pg_temp.st(3), '10:active,10:queued', 'scenario 3: A has 10 and is active, B has 10 and is queued');
select ok(pg_temp.inv(3) and pg_temp.inv(4), 'scenario 3: allocations add up to each refund quantity');

-- Scenario 4: line of 20 depletes A and B, C is active
select pg_temp.sell(5, 4, 20);
select is(pg_temp.st(4), '0:depleted,0:depleted,10:active', 'scenario 4: A and B depleted, C active with 10');
select pg_temp.refund(5, 5, 3);
select is(pg_temp.ra(5), '3@550', 'scenario 4: the refund of 3 went to B');
select is(pg_temp.st(4), '0:depleted,3:active,10:queued', 'scenario 4: B is active with 3, C is demoted to queued with 10');
select is(pg_temp.n_active(4), 1, 'scenario 4: exactly one active batch');

-- Scenario 5: two lines deplete A and B, no active batch is left
select pg_temp.sell(6, 5, 10);
select pg_temp.sell(7, 5, 10);
select is(pg_temp.st(5), '0:depleted,0:depleted', 'scenario 5: both batches depleted, no stock');
select pg_temp.refund(6, 6, 4);
select is(pg_temp.st(5), '4:active,0:depleted', 'scenario 5: refund 4 of line 1: A active with 4');
select pg_temp.refund(7, 7, 3);
select is(pg_temp.ra(7), '3@550', 'scenario 5: refund 3 of line 2 went to B');
select is(pg_temp.st(5), '4:active,3:queued', 'scenario 5: B has 3 and is queued (newer than active A), A stays active');

-- Scenario 6: a queued batch without approved_at is never given stock
select pg_temp.sell(8, 6, 10);
select is(pg_temp.st(6), '0:depleted,10:queued', 'scenario 6: A depleted, the unapproved batch is queued with 10');
select pg_temp.refund(8, 8, 4);
select is(pg_temp.st(6), '4:active,10:queued', 'scenario 6: A is active with 4, the unapproved batch still queued with 10');
select is((select quantity_remaining::text || ':' || status::text from public.inventory_batches where id = pg_temp.bid(6, 3)), '10:queued', 'scenario 6: the unapproved batch is unchanged');

-- Scenario 7: a refund spanning two depleted batches
select pg_temp.sell(9, 7, 30);
select is(pg_temp.st(7), '0:depleted,0:depleted,0:depleted', 'scenario 7: all three batches depleted');
select lives_ok($$select pg_temp.refund(9, 9, 15)$$, 'scenario 7: the refund spanning two depleted batches succeeds');
select is(pg_temp.ra(9), '10@600,5@550', 'scenario 7: 10 went to C and 5 to B');
select is(pg_temp.st(7), '0:depleted,5:active,10:queued', 'scenario 7: the older revived batch B is active, the newer C is queued');

-- Cumulative bound
select pg_temp.mkb(8, 10);
select pg_temp.sell(10, 8, 5);
select pg_temp.refund(10, 10, 3);
select lives_ok($$select pg_temp.refund(11, 10, 2)$$, 'line of 5: refunds of 3 then 2 succeed');
select pg_temp.save('bound1', 8);
select throws_ok($$select pg_temp.refund(12, 10, 1)$$, '23514', 'refund exceeds the quantity still refundable', 'line of 5: a further refund of 1 fails 23514');
select ok(pg_temp.same('bound1', 8), 'line of 5: nothing changed after the failed refund (no refund, allocation, flag or batch change)');
select pg_temp.mkb(9, 10);
select pg_temp.sell(11, 9, 5);
select pg_temp.refund(13, 11, 3);
select pg_temp.save('bound2', 9);
select throws_ok($$select pg_temp.refund(14, 11, 3)$$, '23514', 'refund exceeds the quantity still refundable', 'line of 5: refunding 3 then 3 fails on the second');
select ok(pg_temp.same('bound2', 9) and pg_temp.ra(13) = '3@500', 'line of 5: the first refund of 3 is unchanged');
select pg_temp.mkb(10, 10);
select pg_temp.sell(12, 10, 5);
select pg_temp.save('bound3', 10);
select throws_ok($$select pg_temp.refund(15, 12, 6)$$, '23514', 'refund exceeds the quantity still refundable', 'a single refund of 6 on a line of 5 fails 23514');
select ok(pg_temp.same('bound3', 10), 'a refund of 6 on a line of 5 changed nothing');

-- Oversold units
select pg_temp.mkb(11, 0);
select pg_temp.sell(13, 11, 5);
select lives_ok($$select pg_temp.refund(16, 13, 2)$$, 'fully oversold line: a refund of 2 succeeds');
select is(pg_temp.ra(16), '2@over', 'fully oversold line: one allocation row with a null allocation and quantity 2');
select is((select count(*)::int from public.inventory_batches where item_id = pg_temp.item_id(11)), 0, 'fully oversold line: no batch exists');
select is(pg_temp.details(16), '{"quantity": 2, "sale_line_id": "b0000000-0000-0000-0000-000000000013", "refund_method": "cash", "stock_returned": 0, "unreturned_quantity": 2}', 'fully oversold line: exact flag details (nothing returned)');
select pg_temp.mkb(12, 3);
select pg_temp.sell(14, 12, 5);
select is(pg_temp.al(14), '3@500', '3 allocated and 2 oversold: the line has one allocation of 3');
select pg_temp.refund(17, 14, 2);
select is(pg_temp.ra(17), '2@over', '3 allocated and 2 oversold: a refund of 2 returns no stock');
select is(pg_temp.st(12), '0:depleted', '3 allocated and 2 oversold: the batch is unchanged');
select pg_temp.refund(18, 14, 3);
select is(pg_temp.ra(18), '3@500', '3 allocated and 2 oversold: a refund of 3 more returns 3');
select is(pg_temp.st(12), '3:active', '3 allocated and 2 oversold: the batch has 3 and is active');

-- Worked example: line of 10 = A 4 + B 4 + oversold 2
select pg_temp.mkb(13, 4, 4);
select pg_temp.sell(15, 13, 10);
select is(pg_temp.al(15), '4@500,4@550', 'worked example: allocations 4 and 4');
select pg_temp.refund(19, 15, 1);
select is(pg_temp.ra(19), '1@over', 'worked example: refund of 1 returns no stock');
select pg_temp.refund(20, 15, 3);
select is(pg_temp.ra(20), '2@550,1@over', 'worked example: refund of 3 (cumulative 4) returns 2 to B');
select pg_temp.refund(21, 15, 4);
select is(pg_temp.ra(21), '2@550,2@500', 'worked example: refund of 4 (cumulative 8) returns 2 to B and 2 to A');
select pg_temp.refund(22, 15, 2);
select is(pg_temp.ra(22), '2@500', 'worked example: refund of 2 (cumulative 10) returns 2 to A');
select is(pg_temp.st(13), '4:active,4:queued', 'worked example: A has +4 and B has +4 in total, never more');
select ok(pg_temp.inv(19) and pg_temp.inv(20) and pg_temp.inv(21) and pg_temp.inv(22), 'worked example: allocations add up to each refund quantity');
select throws_ok($$select pg_temp.refund(23, 15, 1)$$, '23514', 'refund exceeds the quantity still refundable', 'worked example: the line is fully refunded, one more fails');

-- Voids
select pg_temp.mkb(14, 4, 10);
select pg_temp.sell(16, 14, 6);
select is(pg_temp.al(16), '4@500,2@550', 'void of two batches: the line took 4 from A and 2 from B');
select lives_ok($$select pg_temp.refund(24, 16, 6)$$, 'void of two batches: refunding the whole line succeeds');
select is(pg_temp.ra(24), '2@550,4@500', 'void of two batches: 2 back to B and 4 back to A');
select is(pg_temp.st(14), '4:active,10:queued', 'void of two batches: both batches are restored to their pre-sale remaining');
select pg_temp.mkb(15, 10);
select pg_temp.sell(17, 15, 6);
select pg_temp.refund(25, 17, 2);
select lives_ok($$select pg_temp.refund(26, 17, 4)$$, 'void of a partly refunded line: refunding the remaining 4 succeeds');
select is(pg_temp.st(15), '10:active', 'void of a partly refunded line: the batch is back to 10');
select throws_ok($$select pg_temp.refund(27, 17, 1)$$, '23514', 'refund exceeds the quantity still refundable', 'void of a partly refunded line: nothing is left to refund');

-- Flag
select pg_temp.mkb(16, 10);
select pg_temp.sell(18, 16, 10);
select pg_temp.refund(28, 18, 10);
select is(pg_temp.flags_of(28), 1, 'whole line: one open refund flag');
select is(pg_temp.details(28), '{"quantity": 10, "sale_line_id": "b0000000-0000-0000-0000-000000000018", "refund_method": "cash", "stock_returned": 10, "unreturned_quantity": 0}', 'whole line: exact flag details');
select is(pg_temp.st(16), '10:active', 'whole line: a full-line refund restores exactly the pre-sale remaining');
select pg_temp.mkb(17, 10);
select pg_temp.sell(19, 17, 10);
select pg_temp.refund(29, 19, 4, 'card');
select is(pg_temp.details(29), '{"quantity": 4, "sale_line_id": "b0000000-0000-0000-0000-000000000019", "refund_method": "card", "stock_returned": 4, "unreturned_quantity": 0}', 'partial refund: exact flag details');
select is((select string_agg(f.type::text || '/' || f.reference_type::text || '/' || f.status::text, ',') from public.flags f where f.reference_id = pg_temp.rid(29)), 'refund/refund/open', 'the flag has type refund, reference_type refund and status open');
select is((select count(*)::int from public.flags f where f.reference_id = pg_temp.rid(29) and f.details ? 'reason'), 0, 'the reason is not copied into the flag details');
-- Pre-inserted flag for the same refund id rolls everything back.
select pg_temp.mkb(27, 10);
select pg_temp.sell(39, 27, 5);
insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', pg_temp.rid(91), '{}');
select pg_temp.save('preflag', 27);
select throws_ok($$select pg_temp.refund(91, 39, 2)$$, '23505', null, 'a pre-inserted flag for the refund id makes the refund fail 23505');
select ok(pg_temp.same('preflag', 27) and not exists (select 1 from public.refunds where id = pg_temp.rid(91)), 'the failed refund left no refund row, allocation or stock change');

-- Later-approved batch is never given stock of an oversold line
select pg_temp.mkb(18, 0);
select pg_temp.sell(20, 18, 5);
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values (pg_temp.bid(18, 1), pg_temp.item_id(18), 400, 500, 10, 10, 'active', '2026-02-01 00:00:00+00');
select pg_temp.refund(30, 20, 2);
select is(pg_temp.ra(30), '2@over', 'oversold line with a later batch: the refund is recorded against the oversold units');
select is(pg_temp.st(18), '10:active', 'oversold line with a later batch: that batch is unchanged');

-- Original data is untouched by a refund
select pg_temp.mkb(23, 10, 10);
select pg_temp.sell(35, 23, 12);
create temp table orig as select
  (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sales x) as s,
  (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sale_lines x) as l,
  (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sale_line_allocations x) as a,
  (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.sale_line_id), '')) from public.sale_line_shortfalls x) as sf,
  (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.flags x where x.reference_id = pg_temp.line_id(35)) as f,
  (select count(*) from public.flags x where x.reference_id = pg_temp.line_id(35)) as f_n;
select is((select f_n from orig)::int, 1, 'the line has an earlier price_variance flag');
select pg_temp.refund(31, 35, 5);
select ok(
  (select s from orig) = (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sales x)
  and (select l from orig) = (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sale_lines x)
  and (select a from orig) = (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.sale_line_allocations x)
  and (select sf from orig) = (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.sale_line_id), '')) from public.sale_line_shortfalls x)
  and (select f from orig) = (select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), '')) from public.flags x where x.type <> 'refund' and x.reference_id = pg_temp.line_id(35)),
  'sales, sale_lines, allocations, shortfalls and the earlier flags are row-for-row identical after a refund');
select is(pg_temp.st(23), '3:active,10:queued', 'only inventory_batches changed: 2 back to B, 3 back to A');

-- Other items are untouched
select is((select md5(string_agg(to_jsonb(b)::text, '|' order by b.id)) from public.inventory_batches b where b.item_id = pg_temp.item_id(19)), (select h from bystander), 'the batches of an unrelated item are untouched');

-- Inactive item
select pg_temp.mkb(26, 10);
update public.items set active = false where id = pg_temp.item_id(26);
select pg_temp.sell(38, 26, 5);
select lives_ok($$select pg_temp.refund(90, 38, 2)$$, 'a refund of an inactive item''s line is accepted');
select is(pg_temp.st(26), '7:active', 'inactive item: the stock came back');

-- Columns and constraints (service key)
select pg_temp.mkb(21, 10);
select pg_temp.sell(31, 21, 10);
select pg_temp.mkb(29, 0);
select pg_temp.sell(32, 29, 9007199254740991);
select lives_ok($$select pg_temp.refund(50, 31, 1)$$, 'quantity 1 is accepted');
select lives_ok($$select pg_temp.refund(55, 32, 9007199254740991)$$, 'quantity 9007199254740991 is accepted on a line of that size');
select is((select quantity::text from public.refunds where id = pg_temp.rid(55)), '9007199254740991', 'the maximum quantity is stored exactly');
select is(pg_temp.details(55), '{"quantity": 9007199254740991, "sale_line_id": "b0000000-0000-0000-0000-000000000032", "refund_method": "cash", "stock_returned": 0, "unreturned_quantity": 9007199254740991}', 'the maximum quantity is an exact JSON number in the flag');
select throws_ok($$select pg_temp.refund(51, 31, 0)$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_quantity_min"', 'quantity 0 fails refunds_quantity_min');
select throws_ok($$select pg_temp.refund(52, 31, -1)$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_quantity_min"', 'quantity -1 fails refunds_quantity_min');
select throws_ok($$select pg_temp.refund(53, 31, 1.5)$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_quantity_whole"', 'quantity 1.5 fails refunds_quantity_whole');
select throws_ok($$select pg_temp.refund(54, 31, 9007199254740992)$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_quantity_max"', 'quantity 9007199254740992 fails refunds_quantity_max');
select throws_ok($$select pg_temp.refund(56, 31, 1, 'cash', '')$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_reason_not_blank"', 'an empty reason fails refunds_reason_not_blank');
select throws_ok($$select pg_temp.refund(57, 31, 1, 'cash', '   ')$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_reason_not_blank"', 'a spaces-only reason fails refunds_reason_not_blank');
select throws_ok($$select pg_temp.refund(58, 31, 1, 'cash', E'\t\n')$$, '23514', 'new row for relation "refunds" violates check constraint "refunds_reason_not_blank"', 'a tab/newline-only reason fails refunds_reason_not_blank');
select lives_ok($$select pg_temp.refund(59, 31, 1, 'cash', '  damaged  ')$$, 'a reason with surrounding spaces is accepted');
select is((select reason from public.refunds where id = pg_temp.rid(59)), '  damaged  ', 'the reason is stored exactly as given');
select throws_ok($$select pg_temp.refund(60, 31, 1, 'cheque')$$, '22P02', null, 'refund_method cheque fails 22P02');
select throws_ok($$insert into public.refunds (sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.line_id(31), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23502', null, 'a missing id fails 23502');
select throws_ok($$insert into public.refunds (id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(61), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23502', null, 'a missing sale_line_id fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(62), pg_temp.line_id(31), 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23502', null, 'a missing quantity fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, refund_method, cashier_id, device_time) values (pg_temp.rid(63), pg_temp.line_id(31), 1, 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23502', null, 'a missing reason fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, cashier_id, device_time) values (pg_temp.rid(64), pg_temp.line_id(31), 1, 'x', '00000000-0000-0000-0000-0000000000c1', now())$$, '23502', null, 'a missing refund_method fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id) values (pg_temp.rid(65), pg_temp.line_id(31), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1')$$, '23502', null, 'a missing device_time fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, device_time) values (pg_temp.rid(66), pg_temp.line_id(31), 1, 'x', 'cash', now())$$, '23502', null, 'with the service key a missing cashier_id fails 23502');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(67), 'b0000000-0000-0000-0000-0000000000ee', 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23503', null, 'an unknown sale_line_id fails 23503');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(68), pg_temp.line_id(31), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000ee', now())$$, '23503', null, 'with the service key a cashier_id not in profiles fails 23503');
-- Method and time are not checked: a card sale refunded in cash, time before the sale.
select pg_temp.mkb(28, 10);
select pg_temp.sell(33, 28, 5, 2);
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(69), pg_temp.line_id(33), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', '2020-01-01 00:00:00+00')$$, 'a card sale may be refunded in cash, with a device_time before the sale');

-- Atomic multi-row inserts
select pg_temp.mkb(24, 10);
select pg_temp.sell(36, 24, 5);
select pg_temp.save('atomic1', 24);
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(75), pg_temp.line_id(36), 2, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now()), (pg_temp.rid(76), pg_temp.line_id(36), 4, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23514', 'refund exceeds the quantity still refundable', 'a multi-row insert whose second row is over the bound fails');
select ok(pg_temp.same('atomic1', 24), 'over the bound: no row, allocation, flag or stock change survives');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(77), pg_temp.line_id(36), 2, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now()), (pg_temp.rid(78), pg_temp.line_id(36), 0, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, '23514', null, 'a multi-row insert whose second row is invalid fails');
select ok(pg_temp.same('atomic1', 24), 'invalid row: no row, allocation, flag or stock change survives');
select pg_temp.mkb(25, 4, 4);
select pg_temp.sell(37, 25, 10);
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(81), pg_temp.line_id(37), 3, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now()), (pg_temp.rid(82), pg_temp.line_id(37), 3, 'x', 'cash', '00000000-0000-0000-0000-0000000000c1', now())$$, 'two refunds of one line in one insert succeed');
select is(pg_temp.ra(81) || '|' || pg_temp.ra(82), '1@550,2@over|3@550', 'the rows of one multi-row insert are processed in order without double counting');
select is(pg_temp.st(25), '0:depleted,4:active', 'B is back to 4 and active, A stays depleted');

-- Caller identity and authorization
select pg_temp.mkb(20, 10, 10);
select pg_temp.sell(30, 20, 8);
select pg_temp.save('auth', 20);
select pg_temp.who('c2');
select throws_ok($$select pg_temp.refund(40, 30, 1)$$, '42501', null, 'another cashier cannot refund the line');
select pg_temp.who('b1');
select throws_ok($$select pg_temp.refund(40, 30, 1)$$, '42501', null, 'a buyer cannot refund the line');
select pg_temp.who('a2');
select throws_ok($$select pg_temp.refund(40, 30, 1)$$, '42501', null, 'an inactive admin cannot refund the line');
select pg_temp.who('d1');
select throws_ok($$select pg_temp.refund(40, 30, 1)$$, '42501', null, 'a user without a role cannot refund the line');
select pg_temp.who('c2');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (pg_temp.rid(40), 'b0000000-0000-0000-0000-0000000000ee', 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c2', now())$$, '23503', null, 'an unknown sale_line_id is left to the foreign key (23503)');
select pg_temp.who('');
select ok(pg_temp.same('auth', 20), 'rejected refunds left no refund, flag or stock change');
select pg_temp.who('c1');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, created_at) values (pg_temp.rid(41), pg_temp.line_id(30), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c2', now(), '2020-01-01 00:00:00+00')$$, 'the owner cashier can refund the line');
select pg_temp.who('');
select is((select cashier_id::text from public.refunds where id = pg_temp.rid(41)), '00000000-0000-0000-0000-0000000000c1', 'the stored cashier_id is the caller, not the one the client sent');
select ok((select created_at > '2025-01-01' from public.refunds where id = pg_temp.rid(41)), 'a sent created_at of 2020-01-01 is ignored');
select pg_temp.who('a1');
select lives_ok($$select pg_temp.refund(42, 30, 2)$$, 'an admin can refund a line of another cashier''s sale');
select pg_temp.who('');
select is((select cashier_id::text from public.refunds where id = pg_temp.rid(42)), '00000000-0000-0000-0000-0000000000a1', 'admin refund: cashier_id is the admin');
select is(pg_temp.st(20), '5:active,10:queued', 'admin refund: stock was returned (2 + 1 + 2)');
select is(pg_temp.flags_of(42), 1, 'admin refund: the same flag is raised');
select pg_temp.save('resend', 20);
select pg_temp.who('c2');
select throws_ok($$select pg_temp.refund(42, 30, 1)$$, '42501', null, 'a re-send by another cashier fails 42501 (not silently ignored)');
select pg_temp.who('c1');
select lives_ok($$select pg_temp.refund(42, 30, 5)$$, 'the owner re-sending an admin-made refund id does nothing and raises no error');
select pg_temp.who('a1');
select lives_ok($$select pg_temp.refund(41, 30, 5)$$, 'an admin re-sending the owner''s refund id does nothing and raises no error');
select pg_temp.who('');
select lives_ok($$select pg_temp.refund(41, 30, 5)$$, 'the service key re-sending a refund id does nothing and raises no error');
select ok(pg_temp.same('resend', 20), 're-sends created no second refund, allocation, flag or stock change');
select is((select cashier_id::text || '/' || quantity::text from public.refunds where id = pg_temp.rid(42)), '00000000-0000-0000-0000-0000000000a1/2', 'the original refund row is unchanged (cashier_id still the admin, quantity 2)');
select lives_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, created_at) values (pg_temp.rid(43), pg_temp.line_id(30), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c2', now(), '2020-01-01 00:00:00+00')$$, 'the service key may refund any line');
select is((select cashier_id::text || '/' || created_at::date::text from public.refunds where id = pg_temp.rid(43)), '00000000-0000-0000-0000-0000000000c2/2020-01-01', 'the service key keeps the supplied cashier_id and created_at');
-- Shift rules (#112) replace the old "no shift check": sale 3 is c2's, on closed shift 2 (2026-10-01 to 2026-10-02).
select pg_temp.mkb(31, 10);
select pg_temp.sell(99, 31, 5, 3);
select pg_temp.save('shiftrule', 31);
select pg_temp.who('c2');
select throws_ok($$select pg_temp.refund(44, 99, 1)$$, '23514', null, 'the owner cashier refunding a line of a closed shift outside its window fails 23514');
select pg_temp.who('');
select ok(pg_temp.same('shiftrule', 31), 'the rejected refund of the closed shift created no refund, flag, allocation or stock change');
select pg_temp.who('a1');
select lives_ok($$select pg_temp.refund(45, 99, 1)$$, 'an admin refund of a closed shift''s sale outside its window is accepted');
select pg_temp.who('');
select is((select coalesce(shift_id::text, 'null') from public.refunds where id = pg_temp.rid(45)), 'null', 'the admin refund carries no shift (shift_id null)');
select lives_ok($$select pg_temp.refund(46, 99, 1)$$, 'the service key refund of a closed shift''s sale outside its window is accepted (no shift rule)');

-- Immutability: update, delete and truncate for every caller
select pg_temp.mkb(22, 10);
select pg_temp.sell(34, 22, 5);
select pg_temp.refund(70, 34, 2);
select pg_temp.who('a1');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'admin: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'admin: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'admin: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'admin: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'admin: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'admin: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'admin: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'admin: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'admin: truncate on refund_allocations fails');
select pg_temp.who('b1');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'buyer: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'buyer: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'buyer: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'buyer: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'buyer: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'buyer: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'buyer: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'buyer: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'buyer: truncate on refund_allocations fails');
select pg_temp.who('c1');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'cashier: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'cashier: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'cashier: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'cashier: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'cashier: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'cashier: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'cashier: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'cashier: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'cashier: truncate on refund_allocations fails');
select pg_temp.who('anon');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'anonymous: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'anonymous: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'anonymous: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'anonymous: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'anonymous: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'anonymous: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'anonymous: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'anonymous: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'anonymous: truncate on refund_allocations fails');
select pg_temp.who('d1');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'signed-in user with no role: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'signed-in user with no role: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'signed-in user with no role: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'signed-in user with no role: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'signed-in user with no role: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'signed-in user with no role: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'signed-in user with no role: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'signed-in user with no role: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'signed-in user with no role: truncate on refund_allocations fails');
select pg_temp.who('');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'table owner with no claims: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'table owner with no claims: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'table owner with no claims: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'table owner with no claims: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'table owner with no claims: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'table owner with no claims: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'table owner with no claims: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'table owner with no claims: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'table owner with no claims: truncate on refund_allocations fails');
set local session_replication_role = replica;
select pg_temp.who('');
select throws_ok($$update public.refunds set reason = 'changed' where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'replica role, owner: update on refunds fails');
select throws_ok($$update public.refunds set quantity = quantity where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'replica role, owner: update (no-op) on refunds fails');
select throws_ok($$delete from public.refunds where id = pg_temp.rid(70)$$, '23000', 'refunds is append-only', 'replica role, owner: delete on refunds fails');
select throws_ok($$truncate public.refunds$$, '0A000', null, 'replica role, owner: plain truncate on refunds fails (refund_allocations references it)');
select throws_ok($$truncate public.refunds cascade$$, '23000', null, 'replica role, owner: truncate refunds cascade fails');
select throws_ok($$update public.refund_allocations set quantity = 5 where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'replica role, owner: update on refund_allocations fails');
select throws_ok($$update public.refund_allocations set quantity = quantity where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'replica role, owner: update (no-op) on refund_allocations fails');
select throws_ok($$delete from public.refund_allocations where refund_id = pg_temp.rid(70)$$, '23000', 'refund_allocations is append-only', 'replica role, owner: delete on refund_allocations fails');
select throws_ok($$truncate public.refund_allocations$$, '23000', 'refund_allocations is append-only', 'replica role, owner: truncate on refund_allocations fails');
set local session_replication_role = origin;

-- Referenced rows cannot be removed
select pg_temp.who('');
select throws_ok($$delete from public.sale_lines where id = pg_temp.line_id(34)$$, '23000', 'sale_lines is append-only', 'deleting a sale line that has a refund fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(34)$$, '23000', 'sale_line_allocations is append-only', 'deleting an allocation that has a refund allocation fails');
select throws_ok($$delete from public.inventory_batches where id = pg_temp.bid(22, 1)$$, '23503', null, 'deleting a batch that has been refunded to fails');
select throws_ok($$truncate public.sale_lines cascade$$, '23000', null, 'truncate sale_lines cascade fails');
select throws_ok($$truncate public.sales cascade$$, '23000', null, 'truncate sales cascade fails');
select throws_ok($$truncate public.inventory_batches cascade$$, '23000', null, 'truncate inventory_batches cascade fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', null, 'truncate sale_line_allocations cascade fails');

-- Access
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name in ('refunds', 'refund_allocations') and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type not in ('SELECT', 'INSERT')))), 0, 'anon holds no privilege on the refund tables and authenticated only select and insert (#16)');
select is((select relrowsecurity from pg_class where oid = 'public.refunds'::regclass), true, 'row-level security is enabled on refunds');
select is((select relrowsecurity from pg_class where oid = 'public.refund_allocations'::regclass), true, 'row-level security is enabled on refund_allocations');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename in ('refunds', 'refund_allocations') and roles <> array['authenticated']::name[]), 0, 'no policy on the refund tables is for anon or public (#16)');
select is((select count(*)::int from pg_trigger where tgrelid in ('public.refunds'::regclass, 'public.refund_allocations'::regclass) and not tgisinternal and tgenabled <> 'A'), 0, 'every trigger on the refund tables is enabled always');
select is((select count(*)::int from pg_proc where proname in ('refunds_before_insert', 'refunds_return_stock') and pronamespace = 'public'::regnamespace and proconfig = array['search_path=""'] and prosecdef), 2, 'the trigger functions are security definer with an empty search_path');
select is((select count(*)::int from pg_proc p where proname in ('refunds_before_insert', 'refunds_return_stock') and pronamespace = 'public'::regnamespace and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 0, 'execute on the trigger functions is revoked from anon and authenticated');
select is((select count(*)::int from pg_proc where proname = 'refunds_return_stock' and pronamespace = 'public'::regnamespace and prosrc ~ 'for no key update(.|\n)*for update'), 1, 'the stock trigger locks the item for no key update first, then the batches for update');
reset role;
set local role authenticated;
select pg_temp.who('a1');
select ok((select count(*) from public.refunds) > 0, 'admin can select refunds');
select pg_temp.who('b1');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), gen_random_uuid(), 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000b1', now())$$, '42501', 'new row violates row-level security policy for table "refunds"', 'a buyer cannot insert into refunds (RLS)');
select pg_temp.who('a1');
select throws_ok($$update public.refunds set quantity = 5$$, '42501', null, 'authenticated cannot update refunds');
select throws_ok($$delete from public.refunds$$, '42501', null, 'authenticated cannot delete from refunds');
select ok((select count(*) from public.refund_allocations) > 0, 'admin can select refund_allocations');
select throws_ok($$insert into public.refund_allocations (refund_id, quantity) values (gen_random_uuid(), 1)$$, '42501', null, 'authenticated cannot insert into refund_allocations');
select throws_ok($$update public.refund_allocations set quantity = 5$$, '42501', null, 'authenticated cannot update refund_allocations');
select throws_ok($$delete from public.refund_allocations$$, '42501', null, 'authenticated cannot delete from refund_allocations');
reset role;
set local role anon;
select pg_temp.who('anon');
select throws_ok($$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), 'b0000000-0000-0000-0000-000000000001', 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000a1', now())$$, '42501', null, 'anon cannot insert into refunds');
reset role;
select pg_temp.who('');

-- Every refund of every scenario
select is((select count(*)::int from public.refunds r where (select coalesce(sum(x.quantity), 0) from public.refund_allocations x where x.refund_id = r.id) <> r.quantity), 0, 'for every refund the allocation quantities equal the refund quantity');
select is((select count(*)::int from public.refunds r where (select count(*) from public.flags f where f.type = 'refund' and f.reference_type = 'refund' and f.reference_id = r.id) <> 1), 0, 'every refund has exactly one flag');
select is((select count(*)::int from public.inventory_batches where quantity_remaining > quantity_purchased), 0, 'no batch ever holds more than it purchased');

select * from finish();
rollback;
