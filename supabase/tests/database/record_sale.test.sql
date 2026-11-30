begin;
select plan(84);

-- record_sale (issue #109): one function records a sale and all its lines in one transaction,
-- refuses a sale with no lines, and is idempotent for a phone that re-sends. "No rows" in a test
-- name means the counts of sales, sale_lines, sale_line_allocations, sale_line_shortfalls and every
-- batch's quantity_remaining are unchanged (pg_temp.snap, compared with the mark taken before).
--
-- Fixtures as the postgres superuser (the service key). c1 and c2 are cashiers with an open
-- shift each, a1 an Admin, b1 a Buyer, d1 has no role, c3 is an inactive cashier.
-- Item 1 has one batch (100 left, cost 400, price 500). Item 2 has batch A (2 left, cost 400,
-- price 500) and batch B (10 left, cost 450, price 550), so 3 units span two batches.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'cashier3@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c[1-3]$';
update public.profiles set active = false where id = '00000000-0000-0000-0000-0000000000c3';
insert into public.shifts (id, cashier_id, opened_at, opening_float) values
  ('c1090000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0),
  ('c1090000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c2', '2026-11-01 00:00:00+00', 0);
insert into public.items (id, name, unit) values
  ('10900000-0000-0000-0000-000000000001', 'Item 1', 'tin'),
  ('10900000-0000-0000-0000-000000000002', 'Item 2', 'tin');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  ('30900000-0000-0000-0000-000000000001', '10900000-0000-0000-0000-000000000001', 400, 500, 100, 100, 'active', '2026-01-01 00:00:00+00'),
  ('30900000-0000-0000-0000-000000000002', '10900000-0000-0000-0000-000000000002', 400, 500, 2, 2, 'active', '2026-01-01 00:00:00+00'),
  ('30900000-0000-0000-0000-000000000003', '10900000-0000-0000-0000-000000000002', 450, 550, 10, 10, 'queued', '2026-01-02 00:00:00+00');

-- Helpers (temporary, postgres only).
create function pg_temp.sid(n int) returns uuid language sql as $$ select ('a1090000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.lid(n int) returns uuid language sql as $$ select ('b1090000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.iid(n int) returns uuid language sql as $$ select ('10900000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
-- A valid sale of cashier c1 on c1's open shift; extra overrides or adds keys.
create function pg_temp.sale(n int, extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('id', pg_temp.sid(n), 'cashier_id', '00000000-0000-0000-0000-0000000000c1',
    'shift_id', 'c1090000-0000-0000-0000-000000000001', 'device_time', '2026-11-14T09:00:00Z',
    'payment_method', 'cash') || extra $$;
create function pg_temp.line(n int, item int, q numeric, price numeric default 500) returns jsonb language sql as $$
  select jsonb_build_object('id', pg_temp.lid(n), 'item_id', pg_temp.iid(item), 'quantity', q, 'charged_unit_price', price) $$;
create temp table mark (v text);
create function pg_temp.snap() returns text language sql as $$
  select (select count(*) from public.sales) || '/' || (select count(*) from public.sale_lines) || '/'
    || (select count(*) from public.sale_line_allocations) || '/' || (select count(*) from public.sale_line_shortfalls) || '/'
    || (select coalesce(string_agg(quantity_remaining::text, ',' order by id), '') from public.inventory_batches) $$;
create function pg_temp.mark() returns void language sql as $$
  delete from mark; insert into mark values (pg_temp.snap()) $$;
create function pg_temp.rowh(t text, i uuid) returns text language plpgsql as $$
declare r text;
begin
  execute format('select md5(to_jsonb(x)::text) from public.%I x where x.id = $1', t) into r using i;
  return r;
end $$;
create function pg_temp.alh(l int) returns text language sql as $$
  select coalesce(md5(string_agg(to_jsonb(a)::text, '|' order by a.id)), '') from public.sale_line_allocations a where a.sale_line_id = pg_temp.lid(l) $$;
create function pg_temp.nlines(s int) returns int language sql as $$
  select count(*)::int from public.sale_lines where sale_id = pg_temp.sid(s) $$;
-- Constraint name of the error a statement raises, to tell two foreign keys apart.
create function pg_temp.cname(q text) returns text language plpgsql as $$
declare c text;
begin
  execute q;
  return 'no error';
exception when others then
  get stacked diagnostics c = constraint_name;
  return coalesce(c, sqlstate);
end $$;

-- 1. Two lines on different items
select pg_temp.mark();
select lives_ok($$select public.record_sale(pg_temp.sale(1, '{"payment_reference":"ref-1","payment_method":"card"}'),
  jsonb_build_array(pg_temp.line(1, 1, 4, 520), pg_temp.line(2, 2, 3, 500)))$$,
  'a sale with two lines on different items is recorded');
select is((select count(*)::int from public.sales where id = pg_temp.sid(1)), 1, 'one sales row');
select is((select payment_method::text || '/' || payment_reference || '/' || cashier_id::text || '/' || shift_id::text || '/' || device_time::text from public.sales where id = pg_temp.sid(1)),
  'card/ref-1/00000000-0000-0000-0000-0000000000c1/c1090000-0000-0000-0000-000000000001/2026-11-14 09:00:00+00', 'the sale has the sent values');
select is((select count(*)::int from public.sale_lines where sale_id = pg_temp.sid(1)), 2, 'two sale_lines rows');
select is((select quantity::text || '@' || charged_unit_price::text from public.sale_lines where id = pg_temp.lid(1)), '4@520', 'line 1 has the sent quantity and price');
select is((select quantity::text || '@' || charged_unit_price::text from public.sale_lines where id = pg_temp.lid(2)), '3@500', 'line 2 has the sent quantity and price');
select is((select string_agg(quantity || '@' || unit_cost || '/' || unit_price_expected, ',' order by quantity desc) from public.sale_line_allocations where sale_line_id = pg_temp.lid(1)), '4@400/500', 'line 1 is allocated to its batch');
select is((select string_agg(a.quantity || '@' || a.unit_cost || '/' || a.unit_price_expected, ',' order by b.approved_at) from public.sale_line_allocations a join public.inventory_batches b on b.id = a.batch_id where a.sale_line_id = pg_temp.lid(2)), '2@400/500,1@450/550', 'line 2 spans two batches with different prices');
select is((select string_agg(quantity_remaining::text, ',' order by id) from public.inventory_batches where item_id in (pg_temp.iid(1), pg_temp.iid(2))), '96,0,9', 'stock was deducted for both lines');
select is((select count(*)::int from public.sale_line_shortfalls where sale_line_id in (pg_temp.lid(1), pg_temp.lid(2))), 0, 'no shortfall');

-- 2. Zero lines
select pg_temp.mark();
select throws_ok($$select public.record_sale(pg_temp.sale(2), '[]'::jsonb)$$, '22023', 'a sale needs at least one line', 'p_lines [] fails 22023');
select throws_ok($$select public.record_sale(pg_temp.sale(2), null)$$, '22023', 'a sale needs at least one line', 'p_lines null fails 22023');
select throws_ok($$select public.record_sale(pg_temp.sale(2), '{}'::jsonb)$$, '22023', 'a sale needs at least one line', 'p_lines as an object fails 22023');
select throws_ok($$select public.record_sale(pg_temp.sale(2), '"x"'::jsonb)$$, '22023', 'a sale needs at least one line', 'p_lines as a string fails 22023');
select is(pg_temp.snap(), (select v from mark), 'no rows after the zero-line attempts');

-- 3. Bad p_sale
select throws_ok($$select public.record_sale(null, jsonb_build_array(pg_temp.line(3, 1, 1)))$$, '22023', null, 'null p_sale fails 22023');
select throws_ok($$select public.record_sale('[]'::jsonb, jsonb_build_array(pg_temp.line(3, 1, 1)))$$, '22023', null, 'array p_sale fails 22023');
select throws_ok($$select public.record_sale('"x"'::jsonb, jsonb_build_array(pg_temp.line(3, 1, 1)))$$, '22023', null, 'string p_sale fails 22023');
select throws_ok($$select public.record_sale(pg_temp.sale(3) - 'id', jsonb_build_array(pg_temp.line(3, 1, 1)))$$, '22023', null, 'p_sale without id fails 22023');
select throws_ok($$select public.record_sale(pg_temp.sale(3, '{"id":null}'), jsonb_build_array(pg_temp.line(3, 1, 1)))$$, '22023', null, 'p_sale with a null id fails 22023');
select is(pg_temp.snap(), (select v from mark), 'no rows after the bad p_sale attempts');

-- 4. A bad line among valid lines: valid lines on item 1 sort first and would be allocated
select throws_ok($$select public.record_sale(pg_temp.sale(4), jsonb_build_array(pg_temp.line(4, 1, 5), pg_temp.line(5, 2, 0)))$$, '23514', null, 'quantity 0 fails 23514');
select is(pg_temp.snap(), (select v from mark), 'no rows (no allocation or stock change for the valid line) after quantity 0');
select throws_ok($$select public.record_sale(pg_temp.sale(4), jsonb_build_array(pg_temp.line(4, 1, 5), pg_temp.line(5, 2, 1.5)))$$, '23514', null, 'quantity 1.5 fails 23514');
select is(pg_temp.snap(), (select v from mark), 'no rows after quantity 1.5');
select throws_ok($$select public.record_sale(pg_temp.sale(4), jsonb_build_array(pg_temp.line(4, 1, 5), pg_temp.line(5, 2, 1, -1)))$$, '23514', null, 'a negative price fails 23514');
select is(pg_temp.snap(), (select v from mark), 'no rows after a negative price');

-- 5. Unknown item
select throws_ok($$select public.record_sale(pg_temp.sale(5), jsonb_build_array(pg_temp.line(6, 1, 1), jsonb_build_object('id', pg_temp.lid(7), 'item_id', '10900000-0000-0000-0000-0000000000ff', 'quantity', 1, 'charged_unit_price', 1)))$$, '23503', null, 'an item that is not in items fails 23503');
select is(pg_temp.snap(), (select v from mark), 'no rows after the unknown item');

-- 6. Duplicate line id
select throws_ok($$select public.record_sale(pg_temp.sale(6), jsonb_build_array(pg_temp.line(8, 1, 1), pg_temp.line(8, 2, 1)))$$, '22023', 'duplicate line id', 'the same line id twice fails 22023');
select is(pg_temp.snap(), (select v from mark), 'no rows after the duplicate line id');

-- 7. Sale-level failures
select throws_ok($$select public.record_sale(pg_temp.sale(7, '{"shift_id":null}'), jsonb_build_array(pg_temp.line(9, 1, 1)))$$, '23502', null, 'a null shift_id fails 23502');
select throws_ok($$select public.record_sale(pg_temp.sale(7, '{"payment_method":"cheque"}'), jsonb_build_array(pg_temp.line(9, 1, 1)))$$, '22P02', null, 'payment_method cheque fails 22P02');
select throws_ok($$select public.record_sale(pg_temp.sale(7, '{"payment_reference":"   "}'), jsonb_build_array(pg_temp.line(9, 1, 1)))$$, '23514', null, 'a blank payment_reference fails 23514');
select throws_ok($$select public.record_sale(pg_temp.sale(7, '{"shift_id":"not-a-uuid"}'), jsonb_build_array(pg_temp.line(9, 1, 1)))$$, '22P02', null, 'a malformed uuid fails 22P02');
select is(pg_temp.snap(), (select v from mark), 'no rows after the sale-level failures');

-- 8. Re-send the same sale with the same lines
select pg_temp.mark();
select lives_ok($$select public.record_sale(pg_temp.sale(1, '{"payment_reference":"ref-1","payment_method":"card"}'),
  jsonb_build_array(pg_temp.line(1, 1, 4, 520), pg_temp.line(2, 2, 3, 500)))$$, 're-sending the same sale raises no error');
select is(pg_temp.snap(), (select v from mark), 'no new rows and no stock change after the re-send');

-- 9. Partial re-send: one line synced earlier, then the whole sale is sent
select lives_ok($$select public.record_sale(pg_temp.sale(10), jsonb_build_array(pg_temp.line(10, 1, 2)))$$, 'sale 10 is recorded with its first line only');
create temp table partial as select pg_temp.rowh('sales', pg_temp.sid(10)) as sale_h, pg_temp.rowh('sale_lines', pg_temp.lid(10)) as line_h, pg_temp.alh(10) as al_h;
select lives_ok($$select public.record_sale(pg_temp.sale(10), jsonb_build_array(pg_temp.line(10, 1, 2), pg_temp.line(11, 2, 1)))$$, 're-sending sale 10 with one more line raises no error');
select is(pg_temp.nlines(10), 2, 'the missing line was added');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.lid(11)), 1, 'the added line was allocated');
select is(pg_temp.rowh('sales', pg_temp.sid(10)), (select sale_h from partial), 'the sale row is unchanged');
select is(pg_temp.rowh('sale_lines', pg_temp.lid(10)), (select line_h from partial), 'the existing line is unchanged');
select is(pg_temp.alh(10), (select al_h from partial), 'the existing line''s allocations are unchanged');
select is((select quantity_remaining from public.inventory_batches where id = '30900000-0000-0000-0000-000000000001'), 94::numeric, 'item 1 stock was deducted once for sale 1 (4) and once for line 10 (2)');
-- all lines missing: the sale exists with no lines (direct insert)
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values (pg_temp.sid(11), '00000000-0000-0000-0000-0000000000c1', 'c1090000-0000-0000-0000-000000000001', '2026-11-14 09:00:00+00', 'cash');
create temp table empty_sale as select pg_temp.rowh('sales', pg_temp.sid(11)) as sale_h;
select lives_ok($$select public.record_sale(pg_temp.sale(11), jsonb_build_array(pg_temp.line(12, 1, 1), pg_temp.line(13, 2, 1)))$$, 're-sending an existing sale that has no lines raises no error');
select is(pg_temp.nlines(11), 2, 'all its lines were added');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id in (pg_temp.lid(12), pg_temp.lid(13))), 2, 'and allocated');
select is(pg_temp.rowh('sales', pg_temp.sid(11)), (select sale_h from empty_sale), 'the sale row is unchanged');

-- 10. Re-send an existing line id with different content, and a sale id with different content
select pg_temp.mark();
create temp table before_rows as select pg_temp.rowh('sale_lines', pg_temp.lid(1)) as line_h, pg_temp.rowh('sales', pg_temp.sid(1)) as sale_h;
select lives_ok($$select public.record_sale(pg_temp.sale(1), jsonb_build_array(jsonb_build_object('id', pg_temp.lid(1), 'item_id', pg_temp.iid(2), 'quantity', 9, 'charged_unit_price', 1), pg_temp.line(2, 2, 3, 500)))$$,
  're-sending a line id with a different item, quantity and price raises no error');
select is(pg_temp.rowh('sale_lines', pg_temp.lid(1)), (select line_h from before_rows), 'the stored line is unchanged');
select lives_ok($$select public.record_sale(pg_temp.sale(1, '{"payment_method":"mobile_money","shift_id":"c1090000-0000-0000-0000-000000000002","device_time":"2027-01-01T00:00:00Z"}'), jsonb_build_array(pg_temp.line(1, 1, 4, 520)))$$,
  're-sending a sale id with a different payment method, shift and time raises no error');
select is(pg_temp.rowh('sales', pg_temp.sid(1)), (select sale_h from before_rows), 'the stored sale row is unchanged');
select is(pg_temp.snap(), (select v from mark), 'no new rows and no stock change after the different-content re-sends');

-- 11. Cashier identity
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select lives_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000020","cashier_id":"00000000-0000-0000-0000-0000000000c2","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000020","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  'signed-in cashier c1 records a sale naming c2 as cashier_id');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
select throws_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000020","shift_id":"c1090000-0000-0000-0000-000000000002","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000021","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  '42501', null, 'cashier c2 re-sending c1''s sale id with a new line fails 42501');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select cashier_id::text from public.sales where id = pg_temp.sid(20)), '00000000-0000-0000-0000-0000000000c1', 'the stored cashier is the caller, not the sent cashier_id');
select is(pg_temp.nlines(20), 1, 'the other cashier added no line');
-- service key: the sent cashier_id is kept (shift 2 belongs to c2)
select lives_ok($$select public.record_sale(pg_temp.sale(21, '{"cashier_id":"00000000-0000-0000-0000-0000000000c2","shift_id":"c1090000-0000-0000-0000-000000000002"}'), jsonb_build_array(pg_temp.line(22, 1, 1)))$$,
  'service key records a sale for cashier c2');
select is((select cashier_id::text from public.sales where id = pg_temp.sid(21)), '00000000-0000-0000-0000-0000000000c2', 'the sent cashier_id is kept');
select pg_temp.mark();
select throws_ok($$select public.record_sale(pg_temp.sale(22, '{"cashier_id":"00000000-0000-0000-0000-0000000000ff","shift_id":"c1090000-0000-0000-0000-0000000000ff"}'), jsonb_build_array(pg_temp.line(23, 1, 1)))$$,
  '23503', null, 'service key: a cashier_id that is not a profile fails 23503');
select is(pg_temp.cname($$select public.record_sale(pg_temp.sale(22, '{"cashier_id":"00000000-0000-0000-0000-0000000000ff","shift_id":"c1090000-0000-0000-0000-0000000000ff"}'), jsonb_build_array(pg_temp.line(23, 1, 1)))$$),
  'sales_cashier_id_fkey', 'it is the cashier_id foreign key that failed');
select is(pg_temp.snap(), (select v from mark), 'no rows after the unknown cashier');

-- 12. Other roles
select pg_temp.mark();
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000030","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000030","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  '42501', 'only a cashier can record a sale', 'an Admin is rejected with 42501');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000030","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000030","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  '42501', 'only a cashier can record a sale', 'a Buyer is rejected with 42501');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000030","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000030","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  '42501', 'only a cashier can record a sale', 'a user with no role is rejected with 42501');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}', true);
select throws_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000030","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000030","item_id":"10900000-0000-0000-0000-000000000001","quantity":1,"charged_unit_price":500}]')$$,
  '42501', 'only a cashier can record a sale', 'a deactivated cashier is rejected with 42501');
reset role;
select set_config('request.jwt.claims', '', true);
select is(pg_temp.snap(), (select v from mark), 'no rows after the rejected roles');

-- 13. anon and the privilege catalog
set local role anon;
select throws_ok($$select public.record_sale('{}', '[]')$$, '42501', 'permission denied for function record_sale', 'anon cannot call the function');
reset role;
select is((select has_function_privilege('anon', 'public.record_sale(jsonb, jsonb)', 'execute')), false, 'anon has no execute');
select is((select has_function_privilege('authenticated', 'public.record_sale(jsonb, jsonb)', 'execute')), true, 'authenticated has execute');
select is_empty($$ select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.oid = 'public.record_sale(jsonb, jsonb)'::regprocedure and a.grantee = 0 $$, 'public has no execute');
select is((select prosecdef from pg_proc where oid = 'public.record_sale(jsonb, jsonb)'::regprocedure), true, 'the function is security definer');
select ok((select proconfig from pg_proc where oid = 'public.record_sale(jsonb, jsonb)'::regprocedure) @> array['search_path=""'], 'its search_path is empty');

-- 14. A real cashier (grants of #16) can record a sale, and still cannot touch stock tables
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select lives_ok($$select public.record_sale('{"id":"a1090000-0000-0000-0000-000000000040","shift_id":"c1090000-0000-0000-0000-000000000001","device_time":"2026-11-14T09:00:00Z","payment_method":"cash"}',
  '[{"id":"b1090000-0000-0000-0000-000000000040","item_id":"10900000-0000-0000-0000-000000000001","quantity":7,"charged_unit_price":500}]')$$,
  'a signed-in cashier records a sale with a line');
select is((select count(*)::int from public.sale_line_allocations), 0, 'the cashier role sees no allocation rows (row-level security hides them all)');
select throws_ok($$update public.inventory_batches set quantity_remaining = 0$$, '42501', null, 'the cashier role cannot update batches directly');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.lid(40)), 1, 'the cashier''s line was allocated');
select is((select quantity_remaining from public.inventory_batches where id = '30900000-0000-0000-0000-000000000001'), 84::numeric, 'and item 1 stock was deducted (100 - 4 - 2 - 1 - 1 - 1 - 7)');

-- 15. Lines are inserted ordered by item_id, then id, whatever the order sent
select lives_ok($$select public.record_sale(pg_temp.sale(50), jsonb_build_array(pg_temp.line(52, 2, 1), pg_temp.line(51, 1, 1), pg_temp.line(50, 1, 1)))$$, 'sale 50 sent as (Y, X, X) is recorded');
select lives_ok($$select public.record_sale(pg_temp.sale(51), jsonb_build_array(pg_temp.line(53, 2, 1), pg_temp.line(54, 1, 1)))$$, 'sale 51 sent as (Y, X) is recorded');
select is((select array_agg(id order by ctid) from public.sale_lines where sale_id = pg_temp.sid(50)), array[pg_temp.lid(50), pg_temp.lid(51), pg_temp.lid(52)], 'sale 50 lines were inserted ordered by item_id, then id');
select is((select array_agg(id order by ctid) from public.sale_lines where sale_id = pg_temp.sid(51)), array[pg_temp.lid(54), pg_temp.lid(53)], 'sale 51 lines were inserted ordered by item_id');

select * from finish();
rollback;
