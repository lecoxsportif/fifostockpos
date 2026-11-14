begin;
select plan(50);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';

-- Schema
select has_table('public', 'items', 'items table exists');
select has_pk('public', 'items', 'items has a primary key');
select col_type_is('public', 'items', 'id', 'uuid', 'id is a uuid');
select col_not_null('public', 'items', 'name', 'name is required');
select col_not_null('public', 'items', 'unit', 'unit is required');
select col_is_null('public', 'items', 'barcode', 'barcode is optional');
select col_is_null('public', 'items', 'created_by', 'created_by is nullable');

-- Defaults
insert into public.items (id, name, unit)
  values ('10000000-0000-0000-0000-000000000001', 'Tomato Paste 400g', '400g tin');
select is(
  (select reorder_threshold from public.items where id = '10000000-0000-0000-0000-000000000001'),
  0, 'reorder_threshold defaults to 0');
select is(
  (select target_stock from public.items where id = '10000000-0000-0000-0000-000000000001'),
  0, 'target_stock defaults to 0');
select is(
  (select active from public.items where id = '10000000-0000-0000-0000-000000000001'),
  true, 'active defaults to true');
select isnt(
  (select created_at from public.items where id = '10000000-0000-0000-0000-000000000001'),
  null, 'created_at is set');

-- Required and blank name or unit
select throws_ok(
  $$insert into public.items (id, unit) values (gen_random_uuid(), '1kg bag')$$,
  '23502', null, 'item without a name fails');
select throws_ok(
  $$insert into public.items (id, name) values (gen_random_uuid(), 'Rice')$$,
  '23502', null, 'item without a unit fails');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), '   ', '1kg bag')$$,
  '23514', null, 'whitespace-only name fails');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), '', '1kg bag')$$,
  '23514', null, 'empty name fails');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Rice', E' \t ')$$,
  '23514', null, 'whitespace-only unit fails');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Rice', '')$$,
  '23514', null, 'empty unit fails');

-- Barcode
insert into public.items (id, name, unit, barcode)
  values ('10000000-0000-0000-0000-000000000002', 'Sardines', '125g tin', '6001234567890');
select throws_ok(
  $$insert into public.items (id, name, unit, barcode) values (gen_random_uuid(), 'Other', '1 pc', '6001234567890')$$,
  '23505', null, 'duplicate barcode fails');
select lives_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'No code A', '1 pc'), (gen_random_uuid(), 'No code B', '1 pc')$$,
  'many items with a null barcode are allowed');
select throws_ok(
  $$insert into public.items (id, name, unit, barcode) values (gen_random_uuid(), 'Blank', '1 pc', '')$$,
  '23514', null, 'empty-string barcode is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, barcode) values (gen_random_uuid(), 'Blank', '1 pc', '   ')$$,
  '23514', null, 'whitespace-only barcode is rejected');

update public.items set active = false where id = '10000000-0000-0000-0000-000000000002';
select throws_ok(
  $$insert into public.items (id, name, unit, barcode) values (gen_random_uuid(), 'Reuse', '1 pc', '6001234567890')$$,
  '23505', null, 'barcode of an inactive item cannot be reused');

-- Duplicate names
select lives_ok(
  $$insert into public.items (id, name, unit, barcode) values
      (gen_random_uuid(), 'Tomato Paste 400g', '400g tin', '111'),
      (gen_random_uuid(), 'Tomato Paste 400g', '400g tin', null)$$,
  'same name with different or no barcode is allowed');

-- Quantities
select lives_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Q ok', '1 pc', 5, 20)$$,
  'valid threshold and target are accepted');
select lives_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Q eq', '1 pc', 5, 5)$$,
  'target equal to threshold is accepted');
select lives_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Q zero', '1 pc', 0, 0)$$,
  'explicit 0 and 0 are accepted');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold) values (gen_random_uuid(), 'Neg', '1 pc', -1)$$,
  '23514', null, 'negative reorder_threshold is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, target_stock) values (gen_random_uuid(), 'Neg', '1 pc', -1)$$,
  '23514', null, 'negative target_stock is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Low', '1 pc', 10, 5)$$,
  '23514', null, 'target_stock below reorder_threshold is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold) values (gen_random_uuid(), 'Dec', '1 pc', '1.5')$$,
  '22P02', null, 'decimal reorder_threshold is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, target_stock) values (gen_random_uuid(), 'Dec', '1 pc', '2.5')$$,
  '22P02', null, 'decimal target_stock is rejected');
-- A JSON client (the API) sending decimal numbers is also rejected.
select throws_ok(
  $$select * from json_populate_record(null::public.items, '{"reorder_threshold":1.5}')$$,
  '22P02', null, 'decimal reorder_threshold in a JSON payload is rejected');
select throws_ok(
  $$select * from json_populate_record(null::public.items, '{"target_stock":2.5}')$$,
  '22P02', null, 'decimal target_stock in a JSON payload is rejected');

-- Duplicate id
select throws_ok(
  $$insert into public.items (id, name, unit) values ('10000000-0000-0000-0000-000000000001', 'Changed', 'other unit')$$,
  '23505', null, 're-inserting an existing id fails with a unique violation');
select is(
  (select name || '|' || unit from public.items where id = '10000000-0000-0000-0000-000000000001'),
  'Tomato Paste 400g|400g tin', 'existing row is unchanged after the failed re-insert');

-- Lookup indexes
select is(
  (select count(*)::int from pg_indexes
    where schemaname = 'public' and tablename = 'items' and indexdef ilike '%(barcode)%'),
  1, 'an index on barcode exists');
select is(
  (select count(*)::int from pg_indexes
    where schemaname = 'public' and tablename = 'items' and indexdef ilike '%gin_trgm_ops%'),
  1, 'a trigram index on name exists');
select is(
  (select count(*)::int from public.items
    where name ilike '%tomato%' and id = '10000000-0000-0000-0000-000000000001'),
  1, 'searching "tomato" finds "Tomato Paste 400g"');
select is(
  (select count(*)::int from public.items
    where name ilike '%PASTE%' and id = '10000000-0000-0000-0000-000000000001'),
  1, 'searching "PASTE" finds "Tomato Paste 400g"');

-- created_by
insert into public.items (id, name, unit, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', 'By admin', '1 pc', '00000000-0000-0000-0000-0000000000a1'),
  ('10000000-0000-0000-0000-0000000000b1', 'By buyer', '1 pc', '00000000-0000-0000-0000-0000000000b1');
select is(
  (select array_agg(i.id::text order by i.id) from public.items i
     join public.profiles p on p.id = i.created_by where p.role = 'buyer'),
  array['10000000-0000-0000-0000-0000000000b1'],
  'buyer-created items can be found by joining created_by to profiles.role');
select throws_ok(
  $$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'Ghost', '1 pc', gen_random_uuid())$$,
  '23503', null, 'created_by must reference an existing profile');
delete from auth.users where id = '00000000-0000-0000-0000-0000000000b1';
select is(
  (select count(*)::int from public.items
    where id = '10000000-0000-0000-0000-0000000000b1' and created_by is null),
  1, 'deleting the creator keeps the item and nulls created_by');

-- Row-level security: no access for clients until #16
select is(
  (select relrowsecurity from pg_class where oid = 'public.items'::regclass),
  true, 'row-level security is enabled');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$select * from public.items$$, '42501', null, 'signed-in admin cannot read items');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Sneaky', '1 pc')$$,
  '42501', null, 'signed-in admin cannot insert items');
select throws_ok($$update public.items set name = 'Hacked'$$, '42501', null, 'signed-in admin cannot update items');
select throws_ok($$delete from public.items$$, '42501', null, 'signed-in admin cannot delete items');

reset role;
set local role anon;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select * from public.items$$, '42501', null, 'anonymous caller cannot read items');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Sneaky', '1 pc')$$,
  '42501', null, 'anonymous caller cannot insert items');
select throws_ok($$update public.items set name = 'Hacked'$$, '42501', null, 'anonymous caller cannot update items');

select * from finish();
rollback;
