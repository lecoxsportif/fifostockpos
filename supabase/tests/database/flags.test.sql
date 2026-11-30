begin;
select plan(256);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin2@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a3';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c2';
-- Sales need a real shift of the same cashier, open at the sale's device_time (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'cash');

-- Helpers (temporary, postgres only). mk(n, qa, pa, qb, pb): item n with batch A
-- (approved first, active, qa units, selling price pa) and batch B (approved later,
-- queued, qb units, selling price pb); a quantity of 0 means no such batch.
create function pg_temp.item_id(n int) returns uuid language sql as $$ select ('10000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.line_id(n int) returns uuid language sql as $$ select ('b0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.batch_a(n int) returns uuid language sql as $$ select ('30000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.batch_b(n int) returns uuid language sql as $$ select ('30000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.mk(n int, qa numeric, pa numeric, qb numeric, pb numeric) returns void language plpgsql as $$
begin
  insert into public.items (id, name, unit) values (pg_temp.item_id(n), 'Item ' || n, 'tin');
  if qa > 0 then
    insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
    values (pg_temp.batch_a(n), pg_temp.item_id(n), 100, pa, qa, qa, 'active', '2026-01-01 00:00:00+00');
  end if;
  if qb > 0 then
    insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
    values (pg_temp.batch_b(n), pg_temp.item_id(n), 100, pb, qb, qb, 'queued', '2026-01-02 00:00:00+00');
  end if;
end $$;
-- Sends line l of quantity q at price p on item i the way a client does.
create function pg_temp.sell(l int, i int, q numeric, p numeric) returns void language sql as $$
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line_id(l), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(i), q, p)
  on conflict (id) do nothing $$;
-- Number of flags of a type for line l, all flags of line l, all flags.
create function pg_temp.nf(l int, t public.flag_type) returns int language sql as $$
  select count(*)::int from public.flags f where f.reference_id = pg_temp.line_id(l) and f.type = t $$;
create function pg_temp.nl(l int) returns int language sql as $$
  select count(*)::int from public.flags f where f.reference_id = pg_temp.line_id(l) $$;
create function pg_temp.total() returns int language sql as $$ select count(*)::int from public.flags $$;
create function pg_temp.fd(l int, t public.flag_type) returns jsonb language sql as $$
  select f.details from public.flags f where f.reference_id = pg_temp.line_id(l) and f.type = t $$;
create function pg_temp.fid(l int, t public.flag_type) returns uuid language sql as $$
  select f.id from public.flags f where f.reference_id = pg_temp.line_id(l) and f.type = t $$;
create function pg_temp.pv(charged numeric, alloc jsonb) returns jsonb language sql as $$
  select jsonb_build_object('charged_unit_price', charged, 'allocations', alloc) $$;
create function pg_temp.al(batch uuid, q numeric, p numeric) returns jsonb language sql as $$
  select jsonb_build_object('batch_id', batch, 'quantity', q, 'unit_price_expected', p) $$;
-- Batches of an item in FIFO order as 'remaining:status,...'.
create function pg_temp.st(i int) returns text language sql as $$
  select coalesce(string_agg(b.quantity_remaining || ':' || b.status, ',' order by b.approved_at, b.id), '')
  from public.inventory_batches b where b.item_id = pg_temp.item_id(i) $$;
-- Direct flag insert (postgres only); ids are f0000000-...-nn.
create function pg_temp.fl(n int) returns uuid language sql as $$ select ('f0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

-- Schema
select has_table('public', 'flags', 'flags table exists');
select has_pk('public', 'flags', 'flags has a primary key');
select enum_has_labels('public', 'flag_type', array['refund', 'price_variance', 'cash_variance', 'oversell', 'photo_suspect'], 'flag_type has exactly the five values');
select enum_has_labels('public', 'flag_reference_type', array['sale_line', 'refund', 'shift', 'submission'], 'flag_reference_type has exactly the four values');
select enum_has_labels('public', 'flag_status', array['open', 'resolved'], 'flag_status has exactly open and resolved');
select col_type_is('public', 'flags', 'id', 'uuid', 'flags.id is uuid');
select col_type_is('public', 'flags', 'type', 'public.flag_type', 'flags.type is flag_type');
select col_type_is('public', 'flags', 'reference_type', 'public.flag_reference_type', 'flags.reference_type is flag_reference_type');
select col_type_is('public', 'flags', 'reference_id', 'uuid', 'flags.reference_id is uuid');
select col_type_is('public', 'flags', 'details', 'jsonb', 'flags.details is jsonb');
select col_type_is('public', 'flags', 'status', 'public.flag_status', 'flags.status is flag_status');
select col_type_is('public', 'flags', 'resolved_by', 'uuid', 'flags.resolved_by is uuid');
select col_type_is('public', 'flags', 'resolved_at', 'timestamp with time zone', 'flags.resolved_at is timestamptz');
select col_type_is('public', 'flags', 'resolution_note', 'text', 'flags.resolution_note is text');
select col_type_is('public', 'flags', 'created_at', 'timestamp with time zone', 'flags.created_at is timestamptz');
select col_not_null('public', 'flags', 'id', 'flags.id is required');
select col_not_null('public', 'flags', 'type', 'flags.type is required');
select col_not_null('public', 'flags', 'reference_type', 'flags.reference_type is required');
select col_not_null('public', 'flags', 'reference_id', 'flags.reference_id is required');
select col_not_null('public', 'flags', 'details', 'flags.details is required');
select col_not_null('public', 'flags', 'status', 'flags.status is required');
select col_not_null('public', 'flags', 'created_at', 'flags.created_at is required');
select col_is_null('public', 'flags', 'resolved_by', 'flags.resolved_by is nullable');
select col_is_null('public', 'flags', 'resolved_at', 'flags.resolved_at is nullable');
select col_is_null('public', 'flags', 'resolution_note', 'flags.resolution_note is nullable');
select col_has_default('public', 'flags', 'id', 'flags.id has a default');
select col_has_default('public', 'flags', 'status', 'flags.status has a default');
select col_has_default('public', 'flags', 'created_at', 'flags.created_at has a default');
select col_default_is('public', 'flags', 'status', 'open', 'flags.status defaults to open');
select col_is_fk('public', 'flags', 'resolved_by', 'resolved_by references profiles');
select is((select confdeltype::text from pg_constraint where conrelid = 'public.flags'::regclass and contype = 'f'), 'r', 'the resolved_by foreign key is on delete restrict');
select is((select count(*)::int from pg_constraint where conrelid = 'public.flags'::regclass and contype = 'f'), 1, 'flags has no other foreign key (reference_id has none)');
select is((select count(*)::int from pg_constraint where conrelid = 'public.flags'::regclass and conname in ('flags_details_is_object', 'flags_reference_type_matches_type', 'flags_resolution_consistent') and contype = 'c'), 3, 'the three named checks exist');
select has_index('public', 'flags', 'flags_reference_idx', array['reference_type', 'reference_id'], 'index on (reference_type, reference_id)');
select has_index('public', 'flags', 'flags_status_created_at_idx', array['status', 'created_at'], 'index on (status, created_at)');
select is((select indisunique from pg_index where indexrelid = 'public.flags_one_per_line_and_type'::regclass), true, 'flags_one_per_line_and_type is unique');
select is((select indpred is not null from pg_index where indexrelid = 'public.flags_one_per_line_and_type'::regclass), true, 'flags_one_per_line_and_type is partial');

-- Table constraints (direct inserts as postgres)
select throws_ok($$insert into public.flags (reference_type, reference_id, details) values ('sale_line', gen_random_uuid(), '{}')$$, '23502', null, 'insert without type fails');
select throws_ok($$insert into public.flags (type, reference_id, details) values ('oversell', gen_random_uuid(), '{}')$$, '23502', null, 'insert without reference_type fails');
select throws_ok($$insert into public.flags (type, reference_type, details) values ('oversell', 'sale_line', '{}')$$, '23502', null, 'insert without reference_id fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id) values ('oversell', 'sale_line', gen_random_uuid())$$, '23502', null, 'insert without details fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', gen_random_uuid(), '[]')$$, '23514', 'new row for relation "flags" violates check constraint "flags_details_is_object"', 'details [] fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', gen_random_uuid(), '1')$$, '23514', 'new row for relation "flags" violates check constraint "flags_details_is_object"', 'details 1 fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', gen_random_uuid(), 'null'::jsonb)$$, '23514', 'new row for relation "flags" violates check constraint "flags_details_is_object"', 'details json null fails');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', gen_random_uuid(), '{}')$$, 'details {} is accepted');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('price_variance', 'shift', gen_random_uuid(), '{}')$$, '23514', 'new row for relation "flags" violates check constraint "flags_reference_type_matches_type"', 'price_variance with shift fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'refund', gen_random_uuid(), '{}')$$, '23514', 'new row for relation "flags" violates check constraint "flags_reference_type_matches_type"', 'oversell with refund fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'sale_line', gen_random_uuid(), '{}')$$, '23514', 'new row for relation "flags" violates check constraint "flags_reference_type_matches_type"', 'refund with sale_line fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('cash_variance', 'submission', gen_random_uuid(), '{}')$$, '23514', 'new row for relation "flags" violates check constraint "flags_reference_type_matches_type"', 'cash_variance with submission fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('photo_suspect', 'shift', gen_random_uuid(), '{}')$$, '23514', 'new row for relation "flags" violates check constraint "flags_reference_type_matches_type"', 'photo_suspect with shift fails');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', gen_random_uuid(), '{}')$$, 'refund with refund is accepted');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('cash_variance', 'shift', gen_random_uuid(), '{}')$$, 'cash_variance with shift is accepted');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('photo_suspect', 'submission', gen_random_uuid(), '{}')$$, 'photo_suspect with submission is accepted');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('price_variance', 'sale_line', gen_random_uuid(), '{}')$$, 'price_variance with sale_line is accepted');
-- Open or resolved state.
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, resolved_by) values ('oversell', 'sale_line', gen_random_uuid(), '{}', '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'open with resolved_by fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, resolved_at) values ('oversell', 'sale_line', gen_random_uuid(), '{}', now())$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'open with resolved_at fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'x')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'open with resolution_note fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_at, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', now(), 'x')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved without resolved_by fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', 'x')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved without resolved_at fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolved_at) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', now())$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved without resolution_note fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolved_at, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', now(), '')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved with empty note fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolved_at, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', now(), '   ')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved with spaces-only note fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolved_at, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', now(), E'\t\n')$$, '23514', 'new row for relation "flags" violates check constraint "flags_resolution_consistent"', 'resolved with tab/newline-only note fails');
select lives_ok($$insert into public.flags (id, type, reference_type, reference_id, details, status, resolved_by, resolved_at, resolution_note) values (pg_temp.fl(1), 'oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000a1', now(), '  ok  ')$$, 'resolved with note "  ok  " is accepted');
select is((select resolution_note from public.flags where id = pg_temp.fl(1)), '  ok  ', 'the note is stored exactly, not trimmed');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details, status, resolved_by, resolved_at, resolution_note) values ('oversell', 'sale_line', gen_random_uuid(), '{}', 'resolved', '00000000-0000-0000-0000-0000000000ee', now(), 'x')$$, '23503', null, 'resolved_by pointing at a missing profile fails');
-- No foreign key on reference_id.
select lives_ok($$insert into public.flags (id, type, reference_type, reference_id, details) values (pg_temp.fl(2), 'oversell', 'sale_line', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', '{"missing_quantity": 1}')$$, 'a flag with a random reference_id is accepted when inserted directly (documents the absent check)');
select is((select count(*)::int from public.sale_lines where id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'), 0, 'that reference_id points at no sale line');
-- Duplicate guard.
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('price_variance', 'sale_line', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, 'first price_variance for a reference is accepted');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('price_variance', 'sale_line', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, '23505', null, 'a second price_variance for the same reference fails');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, 'a price_variance and an oversell for one reference are both allowed');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('oversell', 'sale_line', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, '23505', null, 'a second oversell for the same reference fails');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}'), ('refund', 'refund', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, '23505', null, 'two refund flags for one reference fail (flags_one_per_refund, added by #14)');
select lives_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('cash_variance', 'shift', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}'), ('cash_variance', 'shift', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, 'a shift may have several cash_variance flags (flags_one_per_shift dropped by #117)');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('photo_suspect', 'submission', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}'), ('photo_suspect', 'submission', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '{}')$$, '23505', null, 'two photo_suspect flags for one submission fail (flags_one_photo_suspect_per_submission, added by #20)');

-- Trigger: fixtures
select pg_temp.mk(1, 10, 1000, 0, 0);
select pg_temp.mk(2, 10, 1000, 0, 0);
select pg_temp.mk(3, 10, 1000, 0, 0);
select pg_temp.mk(4, 10, 1000, 0, 0);
select pg_temp.mk(5, 10, 0, 0, 0);
select pg_temp.mk(6, 10, 0, 0, 0);
select pg_temp.mk(7, 2, 1000, 5, 1500);
select pg_temp.mk(8, 2, 1000, 5, 1500);
select pg_temp.mk(9, 2, 1000, 5, 1500);
select pg_temp.mk(10, 2, 1000, 5, 1000);
select pg_temp.mk(11, 2, 1000, 5, 1500);
select pg_temp.mk(12, 0, 0, 0, 0);
select pg_temp.mk(13, 3, 1000, 0, 0);
select pg_temp.mk(14, 3, 1000, 0, 0);
select pg_temp.mk(15, 0, 0, 0, 0);
select pg_temp.mk(16, 10, 1, 0, 0);
select pg_temp.mk(17, 10, 1000, 0, 0);
select pg_temp.mk(18, 3, 1000, 0, 0);
select pg_temp.mk(19, 10, 1000, 0, 0);
select pg_temp.mk(20, 10, 1000, 0, 0);
select pg_temp.mk(21, 3, 1000, 0, 0);
select pg_temp.mk(22, 10, 1000, 0, 0);
select pg_temp.mk(23, 10, 1000, 0, 0);
select pg_temp.mk(24, 10, 1000, 0, 0);
select pg_temp.mk(25, 10, 1000, 0, 0);

-- Charged at the batch price: no flag
create temp table before_clean as select pg_temp.total() as n;
select pg_temp.sell(1, 1, 3, 1000);
select is(pg_temp.total(), (select n from before_clean), 'charged at the batch price: the number of flags is unchanged');
select is(pg_temp.nl(1), 0, 'charged at the batch price: no flag of any type for the line');
-- Charged higher
select pg_temp.sell(2, 2, 3, 1200);
select is(pg_temp.nl(2), 1, 'charged higher: exactly one flag');
select is(pg_temp.nf(2, 'price_variance'), 1, 'charged higher: it is a price_variance flag');
select is((select reference_type::text || '|' || status::text || '|' || (resolved_by is null)::text || (resolved_at is null)::text || (resolution_note is null)::text from public.flags where id = pg_temp.fid(2, 'price_variance')), 'sale_line|open|truetruetrue', 'charged higher: reference_type sale_line, open, resolved_* null');
select is(pg_temp.fd(2, 'price_variance'), pg_temp.pv(1200, jsonb_build_array(pg_temp.al(pg_temp.batch_a(2), 3, 1000))), 'charged higher: details are exactly the expected object');
select is(jsonb_typeof(pg_temp.fd(2, 'price_variance') -> 'charged_unit_price'), 'number', 'charged higher: charged_unit_price is a JSON number');
select is(jsonb_typeof(pg_temp.fd(2, 'price_variance') #> '{allocations,0,quantity}') || jsonb_typeof(pg_temp.fd(2, 'price_variance') #> '{allocations,0,unit_price_expected}'), 'numbernumber', 'charged higher: quantity and unit_price_expected are JSON numbers');
select is(pg_temp.fd(2, 'price_variance') #>> '{allocations,0,batch_id}', pg_temp.batch_a(2)::text, 'charged higher: the allocation lists the batch id');
-- Charged lower
select pg_temp.sell(3, 3, 3, 800);
select is(pg_temp.nl(3), 1, 'charged lower: exactly one flag');
select is(pg_temp.fd(3, 'price_variance'), pg_temp.pv(800, jsonb_build_array(pg_temp.al(pg_temp.batch_a(3), 3, 1000))), 'charged lower: details are exactly the expected object');
-- Free item and zero batch price
select pg_temp.sell(4, 4, 3, 0);
select is(pg_temp.nl(4), 1, 'free item: one flag');
select is(pg_temp.fd(4, 'price_variance'), pg_temp.pv(0, jsonb_build_array(pg_temp.al(pg_temp.batch_a(4), 3, 1000))), 'free item: charged_unit_price is 0');
select pg_temp.sell(5, 5, 3, 0);
select is(pg_temp.nl(5), 0, 'batch price 0 charged 0: no flag');
select pg_temp.sell(6, 6, 3, 500);
select is(pg_temp.nl(6), 1, 'batch price 0 charged 500: one flag');
select is(pg_temp.fd(6, 'price_variance'), pg_temp.pv(500, jsonb_build_array(pg_temp.al(pg_temp.batch_a(6), 3, 0))), 'batch price 0 charged 500: details are exactly the expected object');
-- Two batches with different prices (A 2 at 1000, B 5 at 1500; a line of 4 takes A x2, B x2)
select pg_temp.sell(7, 7, 4, 1000);
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.line_id(7)), 2, 'two batches: the line spans two allocations');
select is(pg_temp.nl(7), 1, 'two batches charged 1000: exactly one flag');
select is(pg_temp.fd(7, 'price_variance'), pg_temp.pv(1000, jsonb_build_array(pg_temp.al(pg_temp.batch_b(7), 2, 1500))), 'two batches charged 1000: only B (2 at 1500) is listed');
select is(jsonb_array_length(pg_temp.fd(7, 'price_variance') -> 'allocations'), 1, 'two batches charged 1000: allocations has exactly one entry');
select pg_temp.sell(8, 8, 4, 1500);
select is(pg_temp.nl(8), 1, 'two batches charged 1500: exactly one flag');
select is(pg_temp.fd(8, 'price_variance'), pg_temp.pv(1500, jsonb_build_array(pg_temp.al(pg_temp.batch_a(8), 2, 1000))), 'two batches charged 1500: only A (2 at 1000) is listed');
select pg_temp.sell(9, 9, 4, 1200);
select is(pg_temp.nl(9), 1, 'two batches charged 1200: exactly one flag');
select is(pg_temp.fd(9, 'price_variance'), pg_temp.pv(1200, jsonb_build_array(pg_temp.al(pg_temp.batch_a(9), 2, 1000), pg_temp.al(pg_temp.batch_b(9), 2, 1500))), 'two batches charged 1200: both listed in FIFO order');
select is(pg_temp.st(9), '0:depleted,3:active', 'two batches: stock was deducted as well');
select pg_temp.sell(10, 10, 4, 1000);
select is(pg_temp.nl(10), 0, 'two batches at the same price charged at that price: no flag');
select pg_temp.sell(11, 11, 4, 1200);
select is((select count(*)::int from public.flags where reference_id = pg_temp.line_id(11) and type = 'price_variance'), 1, 'two differing allocations: still exactly one flag, not one per allocation');
-- Oversell, full
select pg_temp.sell(12, 12, 5, 700);
select is((select quantity::text from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(12)), '5', 'oversell full: shortfall of 5');
select is(pg_temp.nl(12), 1, 'oversell full: exactly one flag');
select is(pg_temp.nf(12, 'oversell'), 1, 'oversell full: it is an oversell flag');
select is(pg_temp.fd(12, 'oversell'), '{"missing_quantity": 5}'::jsonb, 'oversell full: details are exactly {"missing_quantity": 5}');
select is(jsonb_typeof(pg_temp.fd(12, 'oversell') -> 'missing_quantity'), 'number', 'oversell full: missing_quantity is a JSON number');
select is(pg_temp.nf(12, 'price_variance'), 0, 'oversell full: no price_variance flag');
-- Oversell, partial
select pg_temp.sell(13, 13, 5, 1000);
select is(pg_temp.nl(13), 1, 'oversell partial at the batch price: one flag');
select is(pg_temp.fd(13, 'oversell'), '{"missing_quantity": 2}'::jsonb, 'oversell partial: missing_quantity is 2');
select is(pg_temp.nf(13, 'price_variance'), 0, 'oversell partial at the batch price: no price_variance flag');
select pg_temp.sell(14, 14, 5, 1200);
select is(pg_temp.nl(14), 2, 'oversell partial charged 1200: two flags in total');
select is(pg_temp.fd(14, 'oversell'), '{"missing_quantity": 2}'::jsonb, 'oversell partial charged 1200: oversell with missing 2');
select is(pg_temp.fd(14, 'price_variance'), pg_temp.pv(1200, jsonb_build_array(pg_temp.al(pg_temp.batch_a(14), 3, 1000))), 'oversell partial charged 1200: price_variance lists the one allocation of 3');
-- Bounds
select pg_temp.sell(15, 15, 9007199254740991, 1);
select is(pg_temp.fd(15, 'oversell') ->> 'missing_quantity', '9007199254740991', 'bounds: missing_quantity is 9007199254740991 exactly');
select pg_temp.sell(16, 16, 1, 9007199254740991);
select is(pg_temp.fd(16, 'price_variance') ->> 'charged_unit_price', '9007199254740991', 'bounds: charged_unit_price is 9007199254740991 exactly');
select is(pg_temp.fd(16, 'price_variance') #>> '{allocations,0,unit_price_expected}', '1', 'bounds: the expected price is 1');
-- Inactive item
update public.items set active = false where id = pg_temp.item_id(17);
select pg_temp.sell(17, 17, 3, 1200);
select is(pg_temp.nf(17, 'price_variance'), 1, 'an inactive item is flagged like any other');
-- Flags reference an existing sale line
select is((select count(*)::int from public.flags f where f.reference_type = 'sale_line' and f.reference_id between pg_temp.line_id(1) and pg_temp.line_id(17) and not exists (select 1 from public.sale_lines l where l.id = f.reference_id)), 0, 'trigger-created flags reference an existing sale_lines.id');

-- Idempotency
select pg_temp.sell(18, 18, 5, 1200);
select is(pg_temp.nl(18), 2, 'idempotency setup: the first insert created two flags');
create temp table before_resend as select pg_temp.total() as n, pg_temp.st(18) as st, (select md5(string_agg(to_jsonb(f)::text, '|' order by f.id)) from public.flags f) as h;
select lives_ok($$select pg_temp.sell(18, 18, 5, 1200)$$, 'an identical re-send raises no error');
select lives_ok($$select pg_temp.sell(18, 18, 1, 1200)$$, 're-send with a different quantity raises no error');
select lives_ok($$select pg_temp.sell(18, 18, 5, 900)$$, 're-send with a different price raises no error');
select lives_ok($$select pg_temp.sell(18, 19, 5, 1200)$$, 're-send with a different item raises no error');
select is(pg_temp.total(), (select n from before_resend), 're-sends: the number of flags is unchanged');
select is((select md5(string_agg(to_jsonb(f)::text, '|' order by f.id)) from public.flags f), (select h from before_resend), 're-sends: no flag row changed');
select is(pg_temp.st(18) || '|' || pg_temp.st(19), (select st from before_resend) || '|10:active', 're-sends: stock is unchanged');
select throws_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(18), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(18), 5, 1200)$$, '23505', null, 'the same line id without on conflict fails');
select is(pg_temp.total(), (select n from before_resend), 'the failed duplicate changes no flag');
-- After one of the flags was resolved (as the postgres owner, directly)
update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a1', resolved_at = now(), resolution_note = 'done' where id = pg_temp.fid(18, 'oversell');
select pg_temp.sell(18, 18, 5, 1200);
select is(pg_temp.nl(18), 2, 're-send after a resolve: still two flags');
select is((select count(*)::int from public.flags where reference_id = pg_temp.line_id(18) and status = 'open'), 1, 're-send after a resolve: no new open flag appears');

-- Multi-row insert: one clean, one price variance, one oversell (item 20, 10 units at 1000)
create temp table before_multi as select pg_temp.total() as n;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values
  (pg_temp.line_id(30), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(20), 2, 1000),
  (pg_temp.line_id(31), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(20), 2, 1200),
  (pg_temp.line_id(32), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(20), 20, 1000);
select is(pg_temp.total(), (select n from before_multi) + 2, 'multi-row insert: exactly 2 flags');
select is(pg_temp.nl(30), 0, 'multi-row insert: the clean line has no flag');
select is(pg_temp.nf(31, 'price_variance'), 1, 'multi-row insert: the variance line has its price_variance flag');
select is(pg_temp.nl(31), 1, 'multi-row insert: the variance line has no other flag');
select is(pg_temp.fd(32, 'oversell'), '{"missing_quantity": 14}'::jsonb, 'multi-row insert: the oversell line has its oversell flag (14 missing)');
select is(pg_temp.nl(32), 1, 'multi-row insert: the oversell line has no other flag');

-- Atomic
create temp table before_atomic as select pg_temp.total() as n;
select throws_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (pg_temp.line_id(33), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(22), 3, 1200), (pg_temp.line_id(34), 'a0000000-0000-0000-0000-000000000001', pg_temp.item_id(22), 0, 1000)$$, '23514', null, 'a multi-row insert with a failing later row fails');
select is(pg_temp.total(), (select n from before_atomic), 'rolled back statement: no flag for any row');
select is(pg_temp.st(22), '10:active', 'rolled back statement: stock is unchanged');
-- A pre-inserted flag for the line id makes flag creation fail
insert into public.flags (type, reference_type, reference_id, details) values ('price_variance', 'sale_line', pg_temp.line_id(35), '{}');
create temp table before_atomic2 as select pg_temp.total() as n;
select throws_ok($$select pg_temp.sell(35, 21, 5, 1200)$$, '23505', null, 'flag creation failing on a duplicate flag fails the insert with 23505');
select is(pg_temp.total(), (select n from before_atomic2), 'failed flag creation: no flag was added');
select is((select count(*)::int from public.sale_lines where id = pg_temp.line_id(35)), 0, 'failed flag creation: the sale line is gone');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = pg_temp.line_id(35)), 0, 'failed flag creation: the allocations are gone');
select is((select count(*)::int from public.sale_line_shortfalls where sale_line_id = pg_temp.line_id(35)), 0, 'failed flag creation: the shortfall is gone');
select is(pg_temp.st(21), '3:active', 'failed flag creation: quantity_remaining is unchanged');

-- Cashier session path: no privilege on flags, flags still created
grant select, insert on public.sales, public.sale_lines to authenticated;
create policy test_read_sales on public.sales for select to authenticated using (true);
create policy test_read_lines on public.sale_lines for select to authenticated using (true);
create policy test_insert_lines on public.sale_lines for insert to authenticated with check (true);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select lives_ok($$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b0000000-0000-0000-0000-000000000040', 'a0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0001-000000000023', 20, 1200)$$, 'a cashier can insert a line on their own sale');
select is((select count(*)::int from public.flags), 0, 'the same cashier reads 0 rows of flags (RLS)');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.flags where reference_id = 'b0000000-0000-0000-0000-000000000040'), 2, 'the cashier insert created both flags');
select is((select details from public.flags where reference_id = 'b0000000-0000-0000-0000-000000000040' and type = 'oversell'), '{"missing_quantity": 10}'::jsonb, 'the cashier oversell flag has the right details');
-- A cashier inserting on another cashier's sale fails 42501 and creates no flag
create temp table before_other as select pg_temp.total() as n;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
select throws_ok($$select pg_temp.sell(42, 24, 3, 1200)$$, '42501', null, 'a cashier adding a line to another cashier''s sale gets 42501');
select set_config('request.jwt.claims', '', true);
select is(pg_temp.total(), (select n from before_other), 'the refused line created no flag');
-- Service key (no claims) gets the same flags as the cashier
select pg_temp.sell(43, 25, 20, 1200);
select is(pg_temp.fd(43, 'price_variance'), pg_temp.pv(1200, jsonb_build_array(pg_temp.al(pg_temp.batch_a(25), 10, 1000))), 'service key: same price_variance shape as the cashier gets');
select is(pg_temp.fd(43, 'oversell'), '{"missing_quantity": 10}'::jsonb, 'service key: same oversell flag as the cashier gets');

-- Replica role: the trigger still fires
select pg_temp.mk(26, 10, 1000, 0, 0);
set local session_replication_role = replica;
select pg_temp.sell(44, 26, 3, 1200);
set local session_replication_role = origin;
select is(pg_temp.nf(44, 'price_variance'), 1, 'under session_replication_role = replica the flag is still raised');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.sale_lines'::regclass and tgname = 'sale_lines_raise_flags'), 'A', 'sale_lines_raise_flags is enabled always');
select is((select tgtype & 1 = 1 and tgtype & 2 = 0 and tgtype & 4 = 4 from pg_trigger where tgrelid = 'public.sale_lines'::regclass and tgname = 'sale_lines_raise_flags'), true, 'sale_lines_raise_flags is an AFTER INSERT row trigger');
select ok('sale_lines_allocate' < 'sale_lines_raise_flags' collate "C", 'the allocation trigger name sorts before the flag trigger name');

-- resolve_flag fixtures (direct inserts as postgres for the three non-trigger types)
insert into public.flags (id, type, reference_type, reference_id, details) values
  (pg_temp.fl(10), 'refund', 'refund', gen_random_uuid(), '{"a": 1}'),
  (pg_temp.fl(11), 'cash_variance', 'shift', gen_random_uuid(), '{"a": 2}'),
  (pg_temp.fl(12), 'photo_suspect', 'submission', gen_random_uuid(), '{"a": 3}'),
  (pg_temp.fl(13), 'oversell', 'sale_line', gen_random_uuid(), '{"a": 4}'),
  (pg_temp.fl(14), 'price_variance', 'sale_line', gen_random_uuid(), '{"a": 5}'),
  (pg_temp.fl(15), 'refund', 'refund', gen_random_uuid(), '{"a": 6}'),
  (pg_temp.fl(16), 'refund', 'refund', gen_random_uuid(), '{"a": 7}');

-- resolve_flag as every role
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'x')$$, '42501', null, 'anon cannot call resolve_flag');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'x')$$, '42501', 'only an active admin can resolve a flag', 'a buyer gets 42501');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', 'x')$$, '42501', null, 'a buyer gets 42501 even for an unknown flag id');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'x')$$, '42501', 'only an active admin can resolve a flag', 'a cashier gets 42501');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', 'x')$$, '42501', null, 'a cashier gets 42501 even for an unknown flag id');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'x')$$, '42501', 'only an active admin can resolve a flag', 'an inactive admin gets 42501');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', 'x')$$, '42501', null, 'an inactive admin gets 42501 even for an unknown flag id');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'x')$$, '42501', 'only an active admin can resolve a flag', 'a user with no role gets 42501');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', 'x')$$, '42501', null, 'a user with no role gets 42501 even for an unknown flag id');
select throws_ok($$select public.resolve_flag(null, null)$$, '42501', null, 'a user with no role gets 42501 before the null checks');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag(null, 'x')$$, '22023', null, 'an admin with a null flag_id gets 22023');
select throws_ok($$select public.resolve_flag(null, null)$$, '22023', null, 'null flag_id and null note gives 22023');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', null)$$, '22023', null, 'a null note gets 22023');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', '')$$, '22023', null, 'an empty note gets 22023');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', '   ')$$, '22023', null, 'a spaces-only note gets 22023');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', E'\t\n')$$, '22023', null, 'a tab/newline-only note gets 22023');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', '')$$, '22023', null, 'a blank note on an unknown flag gets 22023 before P0002');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-0000000000ee', 'x')$$, 'P0002', null, 'an unknown flag id gets P0002');
reset role;
select is((select status::text from public.flags where id = pg_temp.fl(10)), 'open', 'after the failed calls the flag is still open');
-- Success for each type
create temp table snap as select f.id, md5(row(f.id, f.type, f.reference_type, f.reference_id, f.details, f.created_at)::text) as h from public.flags f;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select lives_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', '  fixed  ')$$, 'an admin resolves a refund flag');
select lives_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000011', 'ok')$$, 'an admin resolves a cash_variance flag');
select lives_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000012', 'ok')$$, 'an admin resolves a photo_suspect flag');
select lives_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000013', 'ok')$$, 'an admin resolves an oversell flag');
select lives_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000014', 'ok')$$, 'an admin resolves a price_variance flag');
reset role;
select is((select status::text || '|' || resolved_by::text || '|' || (resolved_at = now())::text || '|' || resolution_note from public.flags where id = pg_temp.fl(10)), 'resolved|00000000-0000-0000-0000-0000000000a1|true|  fixed  ', 'resolved: status, resolved_by = the admin, resolved_at = transaction time, note exactly as given');
select is((select count(*)::int from public.flags where id between pg_temp.fl(10) and pg_temp.fl(14) and status = 'resolved' and resolved_by = '00000000-0000-0000-0000-0000000000a1'), 5, 'all five types were resolved by the admin');
select is((select count(*)::int from public.flags f join snap s on s.id = f.id where md5(row(f.id, f.type, f.reference_type, f.reference_id, f.details, f.created_at)::text) <> s.h), 0, 'no other column changed');
-- Twice
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', 'second')$$, '55000', null, 'a second admin cannot resolve an already resolved flag (55000)');
select throws_ok($$select public.resolve_flag('f0000000-0000-0000-0000-000000000010', '')$$, '22023', null, 'a blank note is checked before the status (22023)');
reset role;
select is((select resolved_by::text || '|' || resolution_note from public.flags where id = pg_temp.fl(10)), '00000000-0000-0000-0000-0000000000a1|  fixed  ', 'the first resolved_by and note are kept');
-- Independent resolution of the two flags of one line (line 14: oversell and price_variance)
select set_config('t.os', pg_temp.fid(14, 'oversell')::text, true), set_config('t.pv', pg_temp.fid(14, 'price_variance')::text, true);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
select lives_ok($$select public.resolve_flag(current_setting('t.os')::uuid, 'stock arrived')$$, 'the oversell flag of a line is resolved');
reset role;
select is((select status::text from public.flags where id = pg_temp.fid(14, 'price_variance')), 'open', 'the price_variance flag of the same line is still open');
select is((select resolved_by::text from public.flags where id = pg_temp.fid(14, 'oversell')), '00000000-0000-0000-0000-0000000000a3', 'the second admin resolved it as themselves');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select lives_ok($$select public.resolve_flag(current_setting('t.pv')::uuid, 'price ok')$$, 'then the price_variance flag is resolved on its own');
reset role;
select is((select resolution_note from public.flags where id = pg_temp.fid(14, 'oversell')), 'stock arrived', 'resolving the second flag did not touch the first');

-- Append-only: delete and truncate (owner with no claims)
select set_config('request.jwt.claims', '', true);
create temp table fsnap as select count(*) as n, md5(string_agg(to_jsonb(f)::text, '|' order by f.id)) as h from public.flags f;
select throws_ok($$delete from public.flags where id = pg_temp.fl(15)$$, '23000', 'flags is append-only', 'owner: delete of an open flag fails');
select throws_ok($$delete from public.flags where id = pg_temp.fl(10)$$, '23000', 'flags is append-only', 'owner: delete of a resolved flag fails');
select throws_ok($$delete from public.flags$$, '23000', 'flags is append-only', 'owner: delete of all flags fails');
select throws_ok($$truncate public.flags$$, '23000', 'flags is append-only', 'owner: truncate fails');
select throws_ok($$truncate public.flags cascade$$, '23000', 'flags is append-only', 'owner: truncate cascade fails');
set local session_replication_role = replica;
select throws_ok($$delete from public.flags where id = pg_temp.fl(15)$$, '23000', 'flags is append-only', 'replica role: delete of an open flag fails');
select throws_ok($$delete from public.flags where id = pg_temp.fl(10)$$, '23000', 'flags is append-only', 'replica role: delete of a resolved flag fails');
select throws_ok($$truncate public.flags$$, '23000', 'flags is append-only', 'replica role: truncate fails');
select throws_ok($$truncate public.flags cascade$$, '23000', 'flags is append-only', 'replica role: truncate cascade fails');
select throws_ok($$update public.flags set details = '{}' where id = pg_temp.fl(15)$$, '23000', null, 'replica role: a forbidden update still fails');
set local session_replication_role = origin;
select is((select count(*) from public.flags), (select n from fsnap), 'after the delete and truncate attempts: all flags are in place');
select is((select md5(string_agg(to_jsonb(f)::text, '|' order by f.id)) from public.flags f), (select h from fsnap), 'after the delete and truncate attempts: no flag changed');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.flags'::regclass and tgname = 'flags_no_delete'), 'A', 'flags_no_delete is enabled always');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.flags'::regclass and tgname = 'flags_no_truncate'), 'A', 'flags_no_truncate is enabled always');
select is((select tgenabled::text from pg_trigger where tgrelid = 'public.flags'::regclass and tgname = 'flags_guard_update'), 'A', 'flags_guard_update is enabled always');

-- Update guard (open flags 15 and 16; resolved flag 10)
select throws_ok($$update public.flags set type = 'cash_variance' where id = pg_temp.fl(15)$$, '23000', null, 'changing type of an open flag fails');
select throws_ok($$update public.flags set reference_type = 'shift' where id = pg_temp.fl(15)$$, '23000', null, 'changing reference_type of an open flag fails');
select throws_ok($$update public.flags set reference_id = gen_random_uuid() where id = pg_temp.fl(15)$$, '23000', null, 'changing reference_id of an open flag fails');
select throws_ok($$update public.flags set details = '{"z": 1}' where id = pg_temp.fl(15)$$, '23000', null, 'changing details of an open flag fails');
select throws_ok($$update public.flags set created_at = created_at + interval '1 day' where id = pg_temp.fl(15)$$, '23000', null, 'changing created_at of an open flag fails');
select throws_ok($$update public.flags set id = gen_random_uuid() where id = pg_temp.fl(15)$$, '23000', null, 'changing id of an open flag fails');
select throws_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a1', resolved_at = now(), resolution_note = 'x', details = '{"z": 1}' where id = pg_temp.fl(15)$$, '23000', null, 'changing details in the same statement as a valid resolve fails');
select throws_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a1', resolved_at = now(), resolution_note = 'x', type = 'cash_variance', reference_type = 'shift' where id = pg_temp.fl(15)$$, '23000', null, 'changing type in the same statement as a valid resolve fails');
select throws_ok($$update public.flags set status = 'open' where id = pg_temp.fl(15)$$, '23000', null, 'a no-op update of an open flag fails');
select throws_ok($$update public.flags set status = 'open', resolved_by = null, resolved_at = null, resolution_note = null where id = pg_temp.fl(10)$$, '23000', null, 're-opening a resolved flag fails');
select throws_ok($$update public.flags set resolution_note = 'changed' where id = pg_temp.fl(10)$$, '23000', null, 'editing the note of a resolved flag fails');
select throws_ok($$update public.flags set resolved_by = '00000000-0000-0000-0000-0000000000a3' where id = pg_temp.fl(10)$$, '23000', null, 'editing resolved_by of a resolved flag fails');
select throws_ok($$update public.flags set resolved_at = now() + interval '1 day' where id = pg_temp.fl(10)$$, '23000', null, 'editing resolved_at of a resolved flag fails');
select throws_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a3', resolved_at = now(), resolution_note = 'again' where id = pg_temp.fl(10)$$, '23000', null, 'resolving a resolved flag by direct update fails');
select throws_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000ee', resolved_at = now(), resolution_note = 'x' where id = pg_temp.fl(15)$$, '23503', null, 'a direct resolve with resolved_by pointing at a missing profile fails 23503');
select throws_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a1', resolved_at = now(), resolution_note = '  ' where id = pg_temp.fl(15)$$, '23514', null, 'a direct resolve with a blank note fails the check (23514)');
select is((select status::text from public.flags where id = pg_temp.fl(15)), 'open', 'after the failed updates the flag is still open');
select lives_ok($$update public.flags set status = 'resolved', resolved_by = '00000000-0000-0000-0000-0000000000a1', resolved_at = now(), resolution_note = 'x' where id = pg_temp.fl(15)$$, 'a direct valid resolve as postgres succeeds');
select is((select status::text || '|' || resolution_note from public.flags where id = pg_temp.fl(15)), 'resolved|x', 'the direct resolve was stored');

-- Privileges
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name = 'flags' and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))), 0, 'anon holds no privilege on flags and authenticated only select (#16)');
select is((select relrowsecurity from pg_class where oid = 'public.flags'::regclass), true, 'row-level security is enabled on flags');
select is((select array_agg(policyname::text) from pg_policies where schemaname = 'public' and tablename = 'flags'), array['flags_select_admin'], 'the only policy on flags is the Admin select policy (#16)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select ok((select count(*) from public.flags) > 0, 'admin can select flags');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', gen_random_uuid(), '{}')$$, '42501', null, 'authenticated cannot insert into flags');
select throws_ok($$update public.flags set status = 'open'$$, '42501', null, 'authenticated cannot update flags');
select throws_ok($$delete from public.flags$$, '42501', null, 'authenticated cannot delete from flags');
select throws_ok($$truncate public.flags$$, '42501', null, 'authenticated cannot truncate flags');
select throws_ok($$truncate public.flags cascade$$, '42501', null, 'authenticated cannot truncate flags cascade');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select * from public.flags$$, '42501', null, 'anon cannot select flags');
select throws_ok($$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', gen_random_uuid(), '{}')$$, '42501', null, 'anon cannot insert into flags');
select throws_ok($$update public.flags set status = 'open'$$, '42501', null, 'anon cannot update flags');
select throws_ok($$delete from public.flags$$, '42501', null, 'anon cannot delete from flags');
select throws_ok($$truncate public.flags$$, '42501', null, 'anon cannot truncate flags');
select throws_ok($$truncate public.flags cascade$$, '42501', null, 'anon cannot truncate flags cascade');
reset role;
select set_config('request.jwt.claims', '', true);
select is(has_function_privilege('anon', 'public.sale_lines_raise_flags()', 'execute'), false, 'sale_lines_raise_flags is not executable by anon');
select is(has_function_privilege('authenticated', 'public.sale_lines_raise_flags()', 'execute'), false, 'sale_lines_raise_flags is not executable by authenticated');
select is(has_function_privilege('public', 'public.sale_lines_raise_flags()', 'execute'), false, 'sale_lines_raise_flags is not executable by public');
select is(has_function_privilege('anon', 'public.prevent_flags_change()', 'execute'), false, 'prevent_flags_change is not executable by anon');
select is(has_function_privilege('authenticated', 'public.prevent_flags_change()', 'execute'), false, 'prevent_flags_change is not executable by authenticated');
select is(has_function_privilege('public', 'public.prevent_flags_change()', 'execute'), false, 'prevent_flags_change is not executable by public');
select is(has_function_privilege('authenticated', 'public.resolve_flag(uuid, text)', 'execute'), true, 'resolve_flag is executable by authenticated');
select is(has_function_privilege('anon', 'public.resolve_flag(uuid, text)', 'execute'), false, 'resolve_flag is not executable by anon');
select is(has_function_privilege('public', 'public.resolve_flag(uuid, text)', 'execute'), false, 'resolve_flag is not executable by public');
select is((select proconfig::text[] @> array['search_path=""'] from pg_proc where oid = 'public.sale_lines_raise_flags()'::regprocedure), true, 'sale_lines_raise_flags sets search_path to empty');
select is((select proconfig::text[] @> array['search_path=""'] from pg_proc where oid = 'public.prevent_flags_change()'::regprocedure), true, 'prevent_flags_change sets search_path to empty');
select is((select proconfig::text[] @> array['search_path=""'] from pg_proc where oid = 'public.resolve_flag(uuid, text)'::regprocedure), true, 'resolve_flag sets search_path to empty');
select is((select prosecdef from pg_proc where oid = 'public.sale_lines_raise_flags()'::regprocedure), true, 'sale_lines_raise_flags is security definer');
select is((select prosecdef from pg_proc where oid = 'public.resolve_flag(uuid, text)'::regprocedure), true, 'resolve_flag is security definer');

select * from finish();
rollback;
