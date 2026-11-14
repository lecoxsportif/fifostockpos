begin;

-- The dev seed (#21, #127) has a buyer-created item; remove the seed inside this transaction
-- (rolled back at the end) so the created_by assertion below sees only its own rows.
-- The sales tables, flags and shifts are append-only (`enable always` delete triggers): disable
-- the user triggers for this transaction, delete in foreign key order, then put every trigger
-- back to exactly its previous tgenabled state.
create temp table seed_trigger_state on commit drop as
  select c.oid::regclass as tbl, t.tgname, t.tgenabled
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where not t.tgisinternal and c.oid in (
    'public.refund_allocations'::regclass, 'public.refunds'::regclass, 'public.flags'::regclass,
    'public.sale_line_shortfalls'::regclass, 'public.sale_line_allocations'::regclass,
    'public.sale_lines'::regclass, 'public.sales'::regclass, 'public.shifts'::regclass);
create temp table seed_trigger_text on commit drop as
  select string_agg(tgname || tgenabled::text, ',' order by tgname) as t from seed_trigger_state;
alter table public.refund_allocations disable trigger user;
alter table public.refunds disable trigger user;
alter table public.flags disable trigger user;
alter table public.sale_line_shortfalls disable trigger user;
alter table public.sale_line_allocations disable trigger user;
alter table public.sale_lines disable trigger user;
alter table public.sales disable trigger user;
alter table public.shifts disable trigger user;
delete from public.refund_allocations where refund_id::text like '5eed%';
delete from public.refunds where id::text like '5eed%';
delete from public.flags where reference_id::text like '5eed%';
delete from public.sale_line_shortfalls where sale_line_id::text like '5eed%';
delete from public.sale_line_allocations where sale_line_id::text like '5eed%';
delete from public.sale_lines where id::text like '5eed%';
delete from public.sales where id::text like '5eed%';
delete from public.shifts where id::text like '5eed%';
do $$
declare r record;
begin
  for r in select * from seed_trigger_state loop
    execute format('alter table %s %s trigger %I', r.tbl,
      case r.tgenabled when 'D' then 'disable' when 'A' then 'enable always'
        when 'R' then 'enable replica' else 'enable' end, r.tgname);
  end loop;
  if (select string_agg(t.tgname || t.tgenabled::text, ',' order by t.tgname)
      from pg_trigger t where not t.tgisinternal and t.tgrelid in (select tbl::oid from seed_trigger_state))
     is distinct from (select t from seed_trigger_text) then
    raise exception 'seed removal block did not restore the triggers';
  end if;
end
$$;
delete from public.inventory_batches where id::text like '5eed%';
delete from public.purchase_submissions where id::text like '5eed%';
delete from public.items where id::text like '5eed%';
delete from auth.users where id::text like '5eed%';
select plan(63);

-- Callable after `set local role` (the security migration, #16, removes the PUBLIC default).
alter default privileges for role postgres grant execute on functions to public;
-- Updates every item as the caller and returns how many rows were affected.
create function pg_temp.rename_all() returns int language plpgsql as $$
declare k int;
begin
  update public.items set name = 'Hacked';
  get diagnostics k = row_count;
  return k;
end $$;

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'doomed-buyer@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b2';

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
  0::numeric, 'reorder_threshold defaults to 0');
select is(
  (select target_stock from public.items where id = '10000000-0000-0000-0000-000000000001'),
  0::numeric, 'target_stock defaults to 0');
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
  '23514', null, 'decimal text reorder_threshold is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, target_stock) values (gen_random_uuid(), 'Dec', '1 pc', '2.5')$$,
  '23514', null, 'decimal text target_stock is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold) values (gen_random_uuid(), 'Dec', '1 pc', 1.5)$$,
  '23514', null, 'decimal literal reorder_threshold is rejected, not rounded');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Dec', '1 pc', 1, 2.5)$$,
  '23514', null, 'decimal literal target_stock is rejected, not rounded');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) select id, name, unit, reorder_threshold, target_stock from json_populate_record(null::public.items,
      '{"id":"10000000-0000-0000-0000-0000000000f1","name":"Dec","unit":"1 pc","reorder_threshold":1.5,"target_stock":5}')$$,
  '23514', null, 'decimal reorder_threshold in a JSON payload is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) select id, name, unit, reorder_threshold, target_stock from json_populate_record(null::public.items,
      '{"id":"10000000-0000-0000-0000-0000000000f2","name":"Dec","unit":"1 pc","reorder_threshold":0,"target_stock":2.5}')$$,
  '23514', null, 'decimal target_stock in a JSON payload is rejected');
select throws_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Big', '1 pc', 0, 9007199254740992)$$,
  '23514', null, 'quantity above Number.MAX_SAFE_INTEGER is rejected');
select lives_ok(
  $$insert into public.items (id, name, unit, reorder_threshold, target_stock) values (gen_random_uuid(), 'Whole', '1 pc', 3.0, 9007199254740991)$$,
  'whole numbers up to Number.MAX_SAFE_INTEGER are accepted');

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
  ('10000000-0000-0000-0000-0000000000b1', 'By buyer', '1 pc', '00000000-0000-0000-0000-0000000000b2');
select is(
  (select array_agg(i.id::text order by i.id) from public.items i
     join public.profiles p on p.id = i.created_by where p.role = 'buyer'),
  array['10000000-0000-0000-0000-0000000000b1'],
  'buyer-created items can be found by joining created_by to profiles.role');
select throws_ok(
  $$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'Ghost', '1 pc', gen_random_uuid())$$,
  '23503', null, 'created_by must reference an existing profile');
delete from auth.users where id = '00000000-0000-0000-0000-0000000000b2';
select is(
  (select count(*)::int from public.items
    where id = '10000000-0000-0000-0000-0000000000b1' and created_by is null),
  1, 'deleting the creator keeps the item and nulls created_by');

-- Row-level security (#16; the full matrix is in security_matrix.test.sql)
select is(
  (select relrowsecurity from pg_class where oid = 'public.items'::regclass),
  true, 'row-level security is enabled');

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select ok((select count(*) from public.items) > 0, 'admin can read items');
select lives_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Admin item', '1 pc')$$,
  'admin can insert items');
select lives_ok($$update public.items set name = 'Renamed' where name = 'Admin item'$$, 'admin can update items');
select throws_ok($$delete from public.items$$, '42501', 'permission denied for table items', 'admin cannot delete items (P)');

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select ok((select count(*) from public.items) > 0, 'buyer can read items');
select lives_ok(
  $$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'Buyer item', '1 pc', '00000000-0000-0000-0000-0000000000b1')$$,
  'buyer can insert a plain item of their own');
select is(pg_temp.rename_all(), 0, 'buyer cannot update items (0 rows)');
select throws_ok($$delete from public.items$$, '42501', 'permission denied for table items', 'buyer cannot delete items (P)');

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select ok((select count(*) from public.items) > 0 and (select count(*) from public.items where not active) = 0, 'cashier reads active items only');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Sneaky', '1 pc')$$,
  '42501', 'new row violates row-level security policy for table "items"', 'cashier cannot insert items (RLS)');
select is(pg_temp.rename_all(), 0, 'cashier cannot update items (0 rows)');
select throws_ok($$delete from public.items$$, '42501', 'permission denied for table items', 'cashier cannot delete items (P)');

reset role;
set local role anon;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select * from public.items$$, '42501', null, 'anonymous caller cannot read items');
select throws_ok(
  $$insert into public.items (id, name, unit) values (gen_random_uuid(), 'Sneaky', '1 pc')$$,
  '42501', null, 'anonymous caller cannot insert items');
select throws_ok($$update public.items set name = 'Hacked'$$, '42501', null, 'anonymous caller cannot update items');
select throws_ok($$delete from public.items$$, '42501', null, 'anonymous caller cannot delete items');

select * from finish();
rollback;
