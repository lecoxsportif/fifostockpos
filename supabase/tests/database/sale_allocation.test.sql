begin;
select plan(291);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c2';
-- Sales need a real shift of the same cashier, open at the sale's device_time (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'cash');

-- Helpers (temporary, postgres only). Item n has batch A (active, remaining 10, cost 400,
-- price 500, approved earlier) and batch B (queued, remaining 10, cost 450, price 550,
-- approved later). Ids are derived from n.
create function pg_temp.item_id(n int) returns uuid language sql as $$ select ('10000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.line_id(n int) returns uuid language sql as $$ select ('b0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.batch_a(n int) returns uuid language sql as $$ select ('30000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.batch_b(n int) returns uuid language sql as $$ select ('30000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.fx(n int) returns void language plpgsql as $$
begin
  insert into public.items (id, name, unit) values (pg_temp.item_id(n), 'Item ' || n, 'tin');
  insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
    (pg_temp.batch_a(n), pg_temp.item_id(n), 400, 500, 10, 10, 'active', '2026-01-01 00:00:00+00'),
    (pg_temp.batch_b(n), pg_temp.item_id(n), 450, 550, 10, 10, 'queued', '2026-01-02 00:00:00+00');
end $$;
-- Sends line l of quantity q on item i the way a client does.
create function pg_temp.sell(l int, i int, q numeric) returns void language sql as $$
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line_id(l), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(i), q, 600)
  on conflict (id) do nothing $$;
-- Batches of an item in FIFO order as 'remaining:status,...'.
create function pg_temp.st(i int) returns text language sql as $$
  select coalesce(string_agg(b.quantity_remaining || ':' || b.status, ',' order by b.approved_at, b.id), '')
  from public.inventory_batches b where b.item_id = pg_temp.item_id(i) $$;
-- Allocations of a line in FIFO order as 'quantity@cost/price,...'.
create function pg_temp.al(l int) returns text language sql as $$
  select coalesce(string_agg(a.quantity || '@' || a.unit_cost || '/' || a.unit_price_expected, ',' order by b.approved_at, b.id), '')
  from public.sale_line_allocations a join public.inventory_batches b on b.id = a.batch_id
  where a.sale_line_id = pg_temp.line_id(l) $$;
create function pg_temp.sf(l int) returns text language sql as $$
  select coalesce((select s.quantity::text from public.sale_line_shortfalls s where s.sale_line_id = pg_temp.line_id(l)), '0') $$;
-- Invariant: allocations plus shortfall equal the line quantity.
create function pg_temp.inv(l int) returns boolean language sql as $$
  select coalesce((select sum(a.quantity) from public.sale_line_allocations a where a.sale_line_id = pg_temp.line_id(l)), 0)
    + pg_temp.sf(l)::numeric = (select x.quantity from public.sale_lines x where x.id = pg_temp.line_id(l)) $$;
create function pg_temp.n_active(i int) returns int language sql as $$
  select count(*)::int from public.inventory_batches b where b.item_id = pg_temp.item_id(i) and b.status = 'active' $$;
create function pg_temp.n_alloc() returns int language sql as $$ select count(*)::int from public.sale_line_allocations $$;
create function pg_temp.n_short() returns int language sql as $$ select count(*)::int from public.sale_line_shortfalls $$;

select pg_temp.fx(n) from generate_series(1, 40) n;
-- A bystander item with its own batches, compared before and after everything below.
select pg_temp.fx(99);
create temp table bystander as select md5(string_agg(to_jsonb(b)::text, '|' order by b.id)) as h from public.inventory_batches b where b.item_id = pg_temp.item_id(99);

-- Schema
select has_table('public', 'sale_line_allocations', 'sale_line_allocations table exists');
select has_pk('public', 'sale_line_allocations', 'sale_line_allocations has a primary key');
select has_table('public', 'sale_line_shortfalls', 'sale_line_shortfalls table exists');
select has_pk('public', 'sale_line_shortfalls', 'sale_line_shortfalls has a primary key');
select col_type_is('public', 'sale_line_allocations', 'id', 'uuid', 'sale_line_allocations.id is uuid');
select col_not_null('public', 'sale_line_allocations', 'id', 'sale_line_allocations.id is required');
select col_type_is('public', 'sale_line_allocations', 'sale_line_id', 'uuid', 'sale_line_allocations.sale_line_id is uuid');
select col_not_null('public', 'sale_line_allocations', 'sale_line_id', 'sale_line_allocations.sale_line_id is required');
select col_type_is('public', 'sale_line_allocations', 'batch_id', 'uuid', 'sale_line_allocations.batch_id is uuid');
select col_not_null('public', 'sale_line_allocations', 'batch_id', 'sale_line_allocations.batch_id is required');
select col_type_is('public', 'sale_line_allocations', 'quantity', 'numeric', 'sale_line_allocations.quantity is numeric');
select col_not_null('public', 'sale_line_allocations', 'quantity', 'sale_line_allocations.quantity is required');
select col_type_is('public', 'sale_line_allocations', 'unit_cost', 'numeric', 'sale_line_allocations.unit_cost is numeric');
select col_not_null('public', 'sale_line_allocations', 'unit_cost', 'sale_line_allocations.unit_cost is required');
select col_type_is('public', 'sale_line_allocations', 'unit_price_expected', 'numeric', 'sale_line_allocations.unit_price_expected is numeric');
select col_not_null('public', 'sale_line_allocations', 'unit_price_expected', 'sale_line_allocations.unit_price_expected is required');
select col_type_is('public', 'sale_line_allocations', 'created_at', 'timestamp with time zone', 'sale_line_allocations.created_at is timestamp with time zone');
select col_not_null('public', 'sale_line_allocations', 'created_at', 'sale_line_allocations.created_at is required');
select col_type_is('public', 'sale_line_shortfalls', 'sale_line_id', 'uuid', 'sale_line_shortfalls.sale_line_id is uuid');
select col_not_null('public', 'sale_line_shortfalls', 'sale_line_id', 'sale_line_shortfalls.sale_line_id is required');
select col_type_is('public', 'sale_line_shortfalls', 'quantity', 'numeric', 'sale_line_shortfalls.quantity is numeric');
select col_not_null('public', 'sale_line_shortfalls', 'quantity', 'sale_line_shortfalls.quantity is required');
select col_type_is('public', 'sale_line_shortfalls', 'created_at', 'timestamp with time zone', 'sale_line_shortfalls.created_at is timestamp with time zone');
select col_not_null('public', 'sale_line_shortfalls', 'created_at', 'sale_line_shortfalls.created_at is required');
select col_has_default('public', 'sale_line_allocations', 'id', 'allocation id has a default');
select col_has_default('public', 'sale_line_allocations', 'created_at', 'allocation created_at has a default');
select col_has_default('public', 'sale_line_shortfalls', 'created_at', 'shortfall created_at has a default');
select col_is_pk('public', 'sale_line_shortfalls', 'sale_line_id', 'the shortfall primary key is sale_line_id');
select col_is_fk('public', 'sale_line_allocations', 'sale_line_id', 'allocation sale_line_id references sale_lines');
select col_is_fk('public', 'sale_line_allocations', 'batch_id', 'allocation batch_id references inventory_batches');
select col_is_fk('public', 'sale_line_shortfalls', 'sale_line_id', 'shortfall sale_line_id references sale_lines');
select is((select string_agg(confdeltype::text, ',') from pg_constraint where conrelid = 'public.sale_line_allocations'::regclass and contype = 'f'), 'r,r', 'both allocation foreign keys are on delete restrict');
select is((select confdeltype::text from pg_constraint where conrelid = 'public.sale_line_shortfalls'::regclass and contype = 'f'), 'r', 'the shortfall foreign key is on delete restrict');
select is((select count(*)::int from pg_constraint where conrelid = 'public.sale_line_allocations'::regclass and conname = 'sale_line_allocations_line_batch_key' and contype = 'u'), 1, 'unique (sale_line_id, batch_id) exists');
select has_index('public', 'sale_line_allocations', 'sale_line_allocations_sale_line_id_idx', array['sale_line_id'], 'index on allocations (sale_line_id)');
select has_index('public', 'sale_line_allocations', 'sale_line_allocations_batch_id_idx', array['batch_id'], 'index on allocations (batch_id)');

-- Allocation
select pg_temp.sell(1, 1, 4);
select is(pg_temp.al(1), '4@400/500', 'line of 4: one allocation of 4 from A at cost 400 and price 500');
select is(pg_temp.st(1), '6:active,10:queued', 'line of 4: A has 6 and is active, B untouched');
select is(pg_temp.sf(1), '0', 'line of 4: no shortfall row');
select ok(pg_temp.inv(1), 'line of 4: allocations plus shortfall equal the quantity');
select pg_temp.sell(2, 2, 10);
select is(pg_temp.al(2), '10@400/500', 'line of 10: one allocation of 10 from A');
select is(pg_temp.st(2), '0:depleted,10:active', 'line of 10: A depleted with 0, B becomes active with 10');
select is(pg_temp.n_active(2), 1, 'line of 10: the item has exactly one active batch');
select is(pg_temp.sf(2), '0', 'line of 10: no shortfall row');
select ok(pg_temp.inv(2), 'line of 10: allocations plus shortfall equal the quantity');
select pg_temp.sell(3, 3, 14);
select is(pg_temp.al(3), '10@400/500,4@450/550', 'line of 14: spans two batches with their own costs and prices');
select is(pg_temp.st(3), '0:depleted,6:active', 'line of 14: A depleted, B active with 6');
select is(pg_temp.sf(3), '0', 'line of 14: no shortfall row');
select ok(pg_temp.inv(3), 'line of 14: allocations plus shortfall equal the quantity');
select pg_temp.sell(4, 4, 20);
select is(pg_temp.al(4), '10@400/500,10@450/550', 'line of 20: allocations 10 and 10');
select is(pg_temp.st(4), '0:depleted,0:depleted', 'line of 20: both batches depleted with 0');
select is((select count(*)::int from public.inventory_batches where item_id = pg_temp.item_id(4) and status in ('active', 'queued')), 0, 'line of 20: no active and no queued batch is left');
select is(pg_temp.sf(4), '0', 'line of 20: no shortfall row');
select ok(pg_temp.inv(4), 'line of 20: allocations plus shortfall equal the quantity');
select pg_temp.sell(5, 5, 25);
select is((select quantity::text from public.sale_lines where id = pg_temp.line_id(5)), '25', 'line of 25: the line is saved');
select is(pg_temp.al(5), '10@400/500,10@450/550', 'line of 25: allocations 10 and 10');
select is(pg_temp.sf(5), '5', 'line of 25: shortfall of 5');
select is(pg_temp.st(5), '0:depleted,0:depleted', 'line of 25: both batches depleted, none below 0');
select ok(pg_temp.inv(5), 'line of 25: allocations plus shortfall equal the quantity');
-- Only depleted batches, and no batches at all.
insert into public.items (id, name, unit) values (pg_temp.item_id(41), 'Item 41', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values (pg_temp.batch_a(41), pg_temp.item_id(41), 400, 500, 10, 0, 'depleted', '2026-01-01 00:00:00+00');
insert into public.items (id, name, unit) values (pg_temp.item_id(42), 'Item 42', 'tin');
select pg_temp.sell(6, 41, 3);
select pg_temp.sell(7, 42, 3);
select is(pg_temp.al(6), '', 'only depleted batches: no allocation');
select is(pg_temp.sf(6), '3', 'only depleted batches: shortfall equals the line quantity');
select is(pg_temp.st(41), '0:depleted', 'only depleted batches: batch unchanged');
select ok(pg_temp.inv(6), 'only depleted batches: allocations plus shortfall equal the quantity');
select is(pg_temp.al(7), '', 'no batches: no allocation');
select is(pg_temp.sf(7), '3', 'no batches: shortfall equals the line quantity');
select is((select count(*)::int from public.inventory_batches where item_id = pg_temp.item_id(42)), 0, 'no batches: none created');
select ok(pg_temp.inv(7), 'no batches: allocations plus shortfall equal the quantity');
-- Two lines of 6, one multi-row insert, then two statements of one transaction.
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(8), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(6), 6, 600), (pg_temp.line_id(9), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(6), 6, 600);
select is(pg_temp.al(8), '6@400/500', 'multi-row insert: the first line takes 6 from A');
select is(pg_temp.al(9), '4@400/500,2@450/550', 'multi-row insert: the second line takes 4 from A and 2 from B');
select is(pg_temp.st(6), '0:depleted,8:active', 'multi-row insert: A depleted, B has 8 and is active');
select ok(pg_temp.inv(8) and pg_temp.inv(9), 'multi-row insert: allocations plus shortfall equal the quantities');
select pg_temp.sell(10, 7, 6);
select pg_temp.sell(11, 7, 6);
select is(pg_temp.al(10), '6@400/500', 'two statements: the first line takes 6 from A');
select is(pg_temp.al(11), '4@400/500,2@450/550', 'two statements: the second line takes 4 from A and 2 from B');
select is(pg_temp.st(7), '0:depleted,8:active', 'two statements: A depleted, B has 8 and is active');
select ok(pg_temp.inv(10) and pg_temp.inv(11), 'two statements: allocations plus shortfall equal the quantities');
-- FIFO order: approved_at, then id. Null approved_at is never drawn from or promoted.
insert into public.items (id, name, unit) values (pg_temp.item_id(43), 'Item 43', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  ('30000000-0000-0000-0003-000000000002', pg_temp.item_id(43), 200, 250, 10, 10, 'queued', '2026-01-01 00:00:00+00'),
  ('30000000-0000-0000-0003-000000000001', pg_temp.item_id(43), 100, 150, 10, 10, 'active', '2026-01-01 00:00:00+00');
select pg_temp.sell(12, 43, 12);
select is(pg_temp.al(12), '10@100/150,2@200/250', 'same approved_at: the lower id is drawn from first');
select is(pg_temp.st(43), '0:depleted,8:active', 'same approved_at: the higher id is promoted next');
insert into public.items (id, name, unit) values (pg_temp.item_id(44), 'Item 44', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values (gen_random_uuid(), pg_temp.item_id(44), 100, 150, 10, 10, 'queued', null);
select pg_temp.sell(13, 44, 4);
select is(pg_temp.al(13), '', 'null approved_at only: no allocation');
select is(pg_temp.sf(13), '4', 'null approved_at only: full shortfall');
select is(pg_temp.st(44), '10:queued', 'null approved_at only: the batch is unchanged and not promoted');
select is((select approved_at is null from public.inventory_batches where item_id = pg_temp.item_id(44)), true, 'null approved_at only: approved_at is still null');
insert into public.items (id, name, unit) values (pg_temp.item_id(45), 'Item 45', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  (pg_temp.batch_a(45), pg_temp.item_id(45), 400, 500, 10, 10, 'active', '2026-01-01 00:00:00+00'),
  (pg_temp.batch_b(45), pg_temp.item_id(45), 450, 550, 10, 10, 'queued', null);
select pg_temp.sell(14, 45, 12);
select is(pg_temp.al(14), '10@400/500', 'active plus unapproved batch: only the approved one is drawn from');
select is(pg_temp.sf(14), '2', 'active plus unapproved batch: the rest is a shortfall');
select is(pg_temp.st(45), '0:depleted,10:queued', 'active plus unapproved batch: the unapproved batch is not promoted');
select ok(pg_temp.inv(14), 'active plus unapproved batch: allocations plus shortfall equal the quantity');
-- Status transitions.
insert into public.items (id, name, unit) values (pg_temp.item_id(46), 'Item 46', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  (pg_temp.batch_a(46), pg_temp.item_id(46), 400, 500, 10, 0, 'depleted', '2026-01-01 00:00:00+00'),
  (pg_temp.batch_b(46), pg_temp.item_id(46), 450, 550, 10, 10, 'queued', '2026-01-02 00:00:00+00'),
  ('30000000-0000-0000-0003-000000000046', pg_temp.item_id(46), 470, 570, 10, 10, 'queued', '2026-01-03 00:00:00+00');
select pg_temp.sell(15, 46, 3);
select is(pg_temp.al(15), '3@450/550', 'queued batch with no active one: drawn from');
select is(pg_temp.st(46), '0:depleted,7:active,10:queued', 'queued batch drawn from partially ends active, the next stays queued');
select is(pg_temp.n_active(46), 1, 'exactly one active batch');
select is(pg_temp.st(8), '10:active,10:queued', 'sanity: an untouched fixture item is unchanged');
select is((select h from bystander), (select md5(string_agg(to_jsonb(b)::text, '|' order by b.id)) from public.inventory_batches b where b.item_id = pg_temp.item_id(99)), 'batches of other items are untouched');
-- An inactive item can still be sold and allocated.
update public.items set active = false where id = pg_temp.item_id(9);
select pg_temp.sell(16, 9, 2);
select is(pg_temp.al(16), '2@400/500', 'an inactive item is allocated');
select is(pg_temp.st(9), '8:active,10:queued', 'an inactive item loses stock');
-- Lines rejected by the sale_lines checks.
select throws_ok($$select pg_temp.sell(17, 10, 0)$$, '23514', null, 'quantity 0 is rejected');
select throws_ok($$select pg_temp.sell(18, 10, 1.5)$$, '23514', null, 'quantity 1.5 is rejected');
select is(pg_temp.st(10), '10:active,10:queued', 'rejected lines change no stock');
select is((select count(*)::int from public.sale_line_allocations a join public.sale_lines l on l.id = a.sale_line_id where l.item_id = pg_temp.item_id(10)) + (select count(*)::int from public.sale_line_shortfalls where sale_line_id in (pg_temp.line_id(17), pg_temp.line_id(18))), 0, 'rejected lines create no allocation and no shortfall');

-- Re-sends and failures
select pg_temp.sell(20, 11, 4);
create temp table before_resend as select pg_temp.n_alloc() as a, pg_temp.n_short() as s, pg_temp.st(11) as st;
select lives_ok($$select pg_temp.sell(20, 11, 4)$$, 'a re-sent identical line raises no error');
select is((select a from before_resend), pg_temp.n_alloc(), 'identical re-send: allocation count unchanged');
select is((select s from before_resend), pg_temp.n_short(), 'identical re-send: shortfall count unchanged');
select is((select st from before_resend), pg_temp.st(11), 'identical re-send: batches unchanged');
select lives_ok($$select pg_temp.sell(20, 11, 1)$$, 'a re-sent line with a different quantity raises no error');
select lives_ok($$select pg_temp.sell(20, 12, 4)$$, 'a re-sent line with a different item raises no error');
select is((select a from before_resend), pg_temp.n_alloc(), 'changed re-send: allocation count unchanged');
select is((select s from before_resend), pg_temp.n_short(), 'changed re-send: shortfall count unchanged');
select is((select st from before_resend), pg_temp.st(11), 'changed re-send: batches unchanged');
select is(pg_temp.st(12), '10:active,10:queued', 'changed re-send: the other item is unchanged');
select is((select quantity::text || '|' || (item_id = pg_temp.item_id(11))::text from public.sale_lines where id = pg_temp.line_id(20)), '4|true', 'changed re-send: the stored line is unchanged');
-- A line with a shortfall, re-sent after a new batch is approved.
select pg_temp.sell(21, 13, 25);
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0003-000000000013', pg_temp.item_id(13), 480, 580, 10, 10, 'active', '2026-02-01 00:00:00+00');
select lives_ok($$select pg_temp.sell(21, 13, 25)$$, 're-sending a line that had a shortfall raises no error');
select is(pg_temp.al(21), '10@400/500,10@450/550', 're-sent shortfall line: no second allocation');
select is(pg_temp.sf(21), '5', 're-sent shortfall line: the shortfall row is unchanged');
select is(pg_temp.st(13), '0:depleted,0:depleted,10:active', 're-sent shortfall line: the new batch is untouched');
-- Same id without on conflict.
select pg_temp.sell(22, 14, 4);
select throws_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(22), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(14), 4, 600)$$, '23505', null, 'the same line id without on conflict fails');
select is(pg_temp.st(14), '6:active,10:queued', 'the failed duplicate changes no stock');
select is(pg_temp.al(22), '4@400/500', 'the failed duplicate adds no allocation');
-- Another cashier's sale.
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
select throws_ok($$select pg_temp.sell(23, 15, 4)$$, '42501', null, 'a cashier adding a line to another cashier''s sale gets 42501');
select set_config('request.jwt.claims', '', true);
select is(pg_temp.st(15), '10:active,10:queued', 'the refused line changes no stock');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.line_id(23)) + (select count(*)::int from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(23)), 0, 'the refused line has no allocation and no shortfall');
-- Unknown item, and all or nothing.
select throws_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(24), 'a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000ee', 3, 600)$$, '23503', null, 'an item_id not in items still fails');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.line_id(24)) + (select count(*)::int from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(24)), 0, 'the unknown item leaves no allocation and no shortfall');
select throws_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(25), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(16), 6, 600), (pg_temp.line_id(26), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(16), 0, 600)$$, '23514', null, 'a failing second line fails the whole insert');
select is(pg_temp.st(16), '10:active,10:queued', 'all or nothing: the first line''s stock change is rolled back');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.line_id(25)) + (select count(*)::int from public.sale_lines where id = pg_temp.line_id(25)), 0, 'all or nothing: the first line and its allocations are gone');
-- Signed-in cashier and service key are allocated identically.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select pg_temp.sell(27, 17, 14);
select set_config('request.jwt.claims', '', true);
select pg_temp.sell(28, 18, 14);
select is(pg_temp.al(27), pg_temp.al(28), 'cashier and service key get identical allocations');
select is(pg_temp.al(27), '10@400/500,4@450/550', 'the allocations are the expected ones');
select is(pg_temp.st(17), pg_temp.st(18), 'cashier and service key leave identical stock');
-- Replica role.
set local session_replication_role = replica;
select pg_temp.sell(29, 19, 4);
set local session_replication_role = origin;
select is(pg_temp.al(29), '4@400/500', 'under session_replication_role = replica the allocation still runs');
select is(pg_temp.st(19), '6:active,10:queued', 'under session_replication_role = replica the stock is still deducted');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_lines'::regclass and tgname = 'sale_lines_allocate'), 'A', 'sale_lines_allocate is enabled always');
-- A cashier without table privileges on batches still deducts stock through the trigger.
grant select, insert on public.sales, public.sale_lines to authenticated;
create policy test_read_sales on public.sales for select to authenticated using (true);
create policy test_read_lines on public.sale_lines for select to authenticated using (true);
create policy test_insert_lines on public.sale_lines for insert to authenticated with check (true);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select lives_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b0000000-0000-0000-0000-000000000030', 'a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0001-000000000020', 4, 600)$$, 'a cashier can insert a sale line');
select throws_ok($$update public.inventory_batches set quantity_remaining = 1$$, '42501', null, 'the same cashier cannot update inventory_batches directly');
reset role;
select is(pg_temp.st(20), '6:active,10:queued', 'the cashier insert deducted stock through the trigger');
select is(pg_temp.al(30), '4@400/500', 'the cashier insert was allocated');

-- Constraints (direct inserts as postgres). Lines 31 to 34 are on an item without batches.
select pg_temp.sell(31, 42, 1);
select pg_temp.sell(32, 42, 1);
select pg_temp.sell(33, 42, 1);
select pg_temp.sell(34, 42, 1);
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(31), pg_temp.batch_a(19), 1, 100, 100)$$, 'allocation quantity 1 is accepted');
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(31), pg_temp.batch_b(19), 9007199254740991, 100, 100)$$, 'allocation quantity 9007199254740991 is accepted');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 0, 100, 100)$$, '23514', null, 'allocation quantity 0 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), -1, 100, 100)$$, '23514', null, 'allocation quantity -1 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1.5, 100, 100)$$, '23514', null, 'allocation quantity 1.5 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 0.5, 100, 100)$$, '23514', null, 'allocation quantity 0.5 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 9007199254740992, 100, 100)$$, '23514', null, 'allocation quantity 9007199254740992 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 'NaN', 100, 100)$$, '23514', null, 'allocation quantity NaN is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), null, 100, 100)$$, '23502', null, 'allocation null quantity is rejected');
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(32), pg_temp.batch_a(19), 1, 0, 100)$$, 'unit_cost 0 is accepted');
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(32), pg_temp.batch_b(19), 1, 9007199254740991, 100)$$, 'unit_cost 9007199254740991 is accepted');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, -1, 100)$$, '23514', null, 'unit_cost -1 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 12.5, 100)$$, '23514', null, 'unit_cost 12.5 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 9007199254740992, 100)$$, '23514', null, 'unit_cost 9007199254740992 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 'NaN', 100)$$, '23514', null, 'unit_cost NaN is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, null, 100)$$, '23502', null, 'null unit_cost is rejected');
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(33), pg_temp.batch_a(19), 1, 100, 0)$$, 'unit_price_expected 0 is accepted');
select lives_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(33), pg_temp.batch_b(19), 1, 100, 9007199254740991)$$, 'unit_price_expected 9007199254740991 is accepted');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 100, -1)$$, '23514', null, 'unit_price_expected -1 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 100, 12.5)$$, '23514', null, 'unit_price_expected 12.5 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 100, 9007199254740992)$$, '23514', null, 'unit_price_expected 9007199254740992 is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 100, 'NaN')$$, '23514', null, 'unit_price_expected NaN is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), pg_temp.batch_a(19), 1, 100, null)$$, '23502', null, 'null unit_price_expected is rejected');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(31), pg_temp.batch_a(19), 1, 100, 100)$$, '23505', null, 'a second allocation for the same line and batch fails');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), '30000000-0000-0000-0000-0000000000ee', 1, 1, 1)$$, '23503', null, 'an unknown batch_id fails');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values ('b0000000-0000-0000-0000-0000000000ee', pg_temp.batch_a(19), 1, 1, 1)$$, '23503', null, 'an unknown sale_line_id fails');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (null, pg_temp.batch_a(19), 1, 1, 1)$$, '23502', null, 'a null sale_line_id fails');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values (pg_temp.line_id(34), null, 1, 1, 1)$$, '23502', null, 'a null batch_id fails');
select throws_ok($$delete from public.inventory_batches where id = pg_temp.batch_a(19)$$, '23503', null, 'deleting a batch that has an allocation fails');
-- The append-only trigger would stop a delete of a sale line first (23000), so it is switched off here
-- to show that the foreign keys also protect lines that have an allocation or a shortfall.
alter table public.sale_lines disable trigger sale_lines_append_only;
select throws_ok($$delete from public.sale_lines where id = pg_temp.line_id(1)$$, '23503', null, 'deleting a sale line that has an allocation fails');
select throws_ok($$delete from public.sale_lines where id = pg_temp.line_id(6)$$, '23503', null, 'deleting a sale line that has a shortfall fails');
alter table public.sale_lines enable always trigger sale_lines_append_only;
select lives_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(1), 1)$$, 'shortfall quantity 1 is accepted');
select lives_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(2), 9007199254740991)$$, 'shortfall quantity 9007199254740991 is accepted');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), 0)$$, '23514', null, 'shortfall quantity 0 is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), -1)$$, '23514', null, 'shortfall quantity -1 is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), 1.5)$$, '23514', null, 'shortfall quantity 1.5 is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), 0.5)$$, '23514', null, 'shortfall quantity 0.5 is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), 9007199254740992)$$, '23514', null, 'shortfall quantity 9007199254740992 is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), 'NaN')$$, '23514', null, 'shortfall quantity NaN is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(3), null)$$, '23502', null, 'shortfall null quantity is rejected');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (pg_temp.line_id(1), 1)$$, '23505', null, 'a second shortfall for the same line fails');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values ('b0000000-0000-0000-0000-0000000000ee', 1)$$, '23503', null, 'a shortfall for an unknown line fails');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values (null, 1)$$, '23502', null, 'a null sale_line_id shortfall fails');

-- Append-only. Allocation rows of line 1, shortfall row of line 5.
create temp table asnap as select (select count(*) from public.sale_line_allocations) as a_n, (select count(*) from public.sale_line_shortfalls) as s_n, (select count(*) from public.inventory_batches) as b_n, (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) as a_h, (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) as s_h;
grant select on asnap to public;
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'admin: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'admin: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'admin: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'admin: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'admin: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'admin: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'admin: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'admin: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'admin: rows unchanged');
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'buyer: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'buyer: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'buyer: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'buyer: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'buyer: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'buyer: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'buyer: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'buyer: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'buyer: rows unchanged');
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'cashier: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'cashier: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'cashier: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'cashier: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'cashier: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'cashier: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'cashier: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'cashier: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'cashier: rows unchanged');
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'anonymous: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'anonymous: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'anonymous: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'anonymous: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'anonymous: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'anonymous: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'anonymous: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'anonymous: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'anonymous: rows unchanged');
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'signed-in user with no role: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'signed-in user with no role: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'signed-in user with no role: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'signed-in user with no role: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'signed-in user with no role: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'signed-in user with no role: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'signed-in user with no role: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'signed-in user with no role: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'signed-in user with no role: rows unchanged');
reset role;
select set_config('request.jwt.claims', '', true);
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'table owner with no claims: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'table owner with no claims: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'table owner with no claims: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'table owner with no claims: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'table owner with no claims: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'table owner with no claims: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'table owner with no claims: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'table owner with no claims: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'table owner with no claims: rows unchanged');
set local session_replication_role = replica;
select throws_ok($$update public.sale_line_allocations set quantity = 5 where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'replica role, owner: update on sale_line_allocations fails');
select throws_ok($$update public.sale_line_allocations set quantity = quantity where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'replica role, owner: update (no-op) on sale_line_allocations fails');
select throws_ok($$delete from public.sale_line_allocations where sale_line_id = pg_temp.line_id(1)$$, '23000', 'sale_line_allocations is append-only', 'replica role, owner: delete on sale_line_allocations fails');
select throws_ok($$truncate public.sale_line_allocations cascade$$, '23000', 'sale_line_allocations is append-only', 'replica role, owner: truncate on sale_line_allocations fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = 9 where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'replica role, owner: update on sale_line_shortfalls fails');
select throws_ok($$update public.sale_line_shortfalls set quantity = quantity where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'replica role, owner: update (no-op) on sale_line_shortfalls fails');
select throws_ok($$delete from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(5)$$, '23000', 'sale_line_shortfalls is append-only', 'replica role, owner: delete on sale_line_shortfalls fails');
select throws_ok($$truncate public.sale_line_shortfalls$$, '23000', 'sale_line_shortfalls is append-only', 'replica role, owner: truncate on sale_line_shortfalls fails');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'replica role, owner: rows unchanged');
set local session_replication_role = origin;
-- Cascading truncates reach the append-only triggers.
select throws_ok($$truncate public.inventory_batches cascade$$, '23000', null, 'truncate inventory_batches cascade fails');
select throws_ok($$truncate public.sale_lines cascade$$, '23000', null, 'truncate sale_lines cascade fails');
select throws_ok($$truncate public.sale_lines$$, '0A000', null, 'plain truncate sale_lines fails (foreign key)');
select throws_ok($$truncate public.sale_line_allocations$$, '0A000', null, 'plain truncate sale_line_allocations fails (refund_allocations references it)');
select ok((select count(*) from public.sale_line_allocations) = (select a_n from asnap) and (select count(*) from public.sale_line_shortfalls) = (select s_n from asnap) and (select md5(string_agg(to_jsonb(a)::text, '|' order by a.id)) from public.sale_line_allocations a) = (select a_h from asnap) and (select md5(string_agg(to_jsonb(s)::text, '|' order by s.sale_line_id)) from public.sale_line_shortfalls s) = (select s_h from asnap), 'after truncate cascade: rows unchanged');
select is((select count(*) from public.inventory_batches), (select b_n from asnap), 'after truncate cascade: all batches are in place');

-- Access
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name in ('sale_line_allocations', 'sale_line_shortfalls') and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))), 0, 'anon holds no privilege on either table and authenticated only select (#16)');
select is((select relrowsecurity from pg_class where oid = 'public.sale_line_allocations'::regclass), true, 'row-level security is enabled on sale_line_allocations');
select is((select relrowsecurity from pg_class where oid = 'public.sale_line_shortfalls'::regclass), true, 'row-level security is enabled on sale_line_shortfalls');
select is((select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename in ('sale_line_allocations', 'sale_line_shortfalls')), array['sale_line_allocations_select_admin', 'sale_line_shortfalls_select_admin'], 'the only policies are the Admin select policies (#16)');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select ok((select count(*) from public.sale_line_allocations) > 0, 'admin can select sale_line_allocations');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values ('b0000000-0000-0000-0000-000000000001', '30000000-0000-0000-0001-000000000001', 1, 1, 1)$$, '42501', null, 'authenticated cannot insert into sale_line_allocations');
select throws_ok($$update public.sale_line_allocations set quantity = 5$$, '42501', null, 'authenticated cannot update sale_line_allocations');
select throws_ok($$delete from public.sale_line_allocations$$, '42501', null, 'authenticated cannot delete from sale_line_allocations');
select throws_ok($$truncate public.sale_line_allocations$$, '42501', null, 'authenticated cannot truncate sale_line_allocations');
select ok((select count(*) from public.sale_line_shortfalls) > 0, 'admin can select sale_line_shortfalls');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values ('b0000000-0000-0000-0000-000000000001', 1)$$, '42501', null, 'authenticated cannot insert into sale_line_shortfalls');
select throws_ok($$update public.sale_line_shortfalls set quantity = 5$$, '42501', null, 'authenticated cannot update sale_line_shortfalls');
select throws_ok($$delete from public.sale_line_shortfalls$$, '42501', null, 'authenticated cannot delete from sale_line_shortfalls');
select throws_ok($$truncate public.sale_line_shortfalls$$, '42501', null, 'authenticated cannot truncate sale_line_shortfalls');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select * from public.sale_line_allocations$$, '42501', null, 'anon cannot select sale_line_allocations');
select throws_ok($$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values ('b0000000-0000-0000-0000-000000000001', '30000000-0000-0000-0001-000000000001', 1, 1, 1)$$, '42501', null, 'anon cannot insert into sale_line_allocations');
select throws_ok($$update public.sale_line_allocations set quantity = 5$$, '42501', null, 'anon cannot update sale_line_allocations');
select throws_ok($$delete from public.sale_line_allocations$$, '42501', null, 'anon cannot delete from sale_line_allocations');
select throws_ok($$truncate public.sale_line_allocations$$, '42501', null, 'anon cannot truncate sale_line_allocations');
select throws_ok($$select * from public.sale_line_shortfalls$$, '42501', null, 'anon cannot select sale_line_shortfalls');
select throws_ok($$insert into public.sale_line_shortfalls (sale_line_id, quantity) values ('b0000000-0000-0000-0000-000000000001', 1)$$, '42501', null, 'anon cannot insert into sale_line_shortfalls');
select throws_ok($$update public.sale_line_shortfalls set quantity = 5$$, '42501', null, 'anon cannot update sale_line_shortfalls');
select throws_ok($$delete from public.sale_line_shortfalls$$, '42501', null, 'anon cannot delete from sale_line_shortfalls');
select throws_ok($$truncate public.sale_line_shortfalls$$, '42501', null, 'anon cannot truncate sale_line_shortfalls');
reset role;
select is((select has_function_privilege('public', 'public.sale_lines_allocate()', 'execute')), false, 'sale_lines_allocate is not executable by public');
select is((select has_function_privilege('anon', 'public.sale_lines_allocate()', 'execute')), false, 'sale_lines_allocate is not executable by anon');
select is((select has_function_privilege('authenticated', 'public.sale_lines_allocate()', 'execute')), false, 'sale_lines_allocate is not executable by authenticated');
select is((select proconfig::text[] @> array['search_path=""'] from pg_proc where oid = 'public.sale_lines_allocate()'::regprocedure), true, 'sale_lines_allocate sets search_path to empty');
select is((select prosecdef from pg_proc where oid = 'public.sale_lines_allocate()'::regprocedure), true, 'sale_lines_allocate is security definer');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_line_allocations'::regclass and tgname = 'sale_line_allocations_append_only'), 'A', 'sale_line_allocations_append_only is enabled always');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_line_allocations'::regclass and tgname = 'sale_line_allocations_no_truncate'), 'A', 'sale_line_allocations_no_truncate is enabled always');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_line_shortfalls'::regclass and tgname = 'sale_line_shortfalls_append_only'), 'A', 'sale_line_shortfalls_append_only is enabled always');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_line_shortfalls'::regclass and tgname = 'sale_line_shortfalls_no_truncate'), 'A', 'sale_line_shortfalls_no_truncate is enabled always');
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name = 'inventory_batches' and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))), 0, 'no write grant was added on inventory_batches (#16 grants authenticated select only)');

-- =======================================================================================
-- #175: promotion goes through inventory_batches_set_active
-- =======================================================================================
select pg_temp.fx(n) from generate_series(201, 209) n;
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values (gen_random_uuid(), pg_temp.item_id(206), 100, 150, 10, 10, 'queued', null);
delete from public.inventory_batches where id = pg_temp.batch_b(206);
select pg_temp.sell(201, 201, 10);
select is(pg_temp.st(201), '0:depleted,10:active', 'helper: 10 over 10:active,10:queued depletes the first and activates the second');
select is(pg_temp.sf(201), '0', 'helper: no shortfall for 10 over 20');
select pg_temp.sell(202, 202, 14);
select is(pg_temp.st(202), '0:depleted,6:active', 'helper: 14 over 10:active,10:queued leaves 6:active');
select pg_temp.sell(203, 203, 25);
select is(pg_temp.st(203), '0:depleted,0:depleted', 'helper: 25 over 20 of stock depletes both and raises no error');
select is(pg_temp.sf(203), '5', 'helper: 25 over 20 of stock records a shortfall of 5');
select pg_temp.sell(204, 204, 4);
select is(pg_temp.st(204), '6:active,10:queued', 'helper: 4 over 10:active,10:queued keeps the active batch active');
select pg_temp.sell(205, 206, 10);
select is(pg_temp.st(206), '0:depleted,10:queued', 'helper: an unapproved batch is left queued and not promoted');
select pg_temp.sell(206, 209, 20);
select is(pg_temp.st(209), '0:depleted,0:depleted', 'helper: an exact depletion over two batches leaves no active batch');
select is(pg_temp.sf(206), '0', 'helper: an exact depletion raises no shortfall');
select pg_temp.sell(207, 207, 10);
select is(pg_temp.st(207), '0:depleted,10:active', 'interference: the sold item moved on');
select is(pg_temp.st(208), '10:active,10:queued', 'interference: a line for item A does not change item B''s batches');
select is((select count(*)::int from pg_proc where proname = 'sale_lines_allocate' and pronamespace = 'public'::regnamespace
  and prosrc ~ 'for no key update(.|\n)*for update(.|\n)*inventory_batches_set_active'
  and prosrc !~ 'status = ''active'''), 1,
  'sale_lines_allocate locks inline and then calls the helper, with no inline promotion');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_lines'::regclass and tgname = 'sale_lines_allocate'), 'A', 'sale_lines_allocate trigger is still enabled always');

select * from finish();
rollback;
