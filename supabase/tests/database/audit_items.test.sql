begin;
select plan(82);

-- Audit of item creation and edits (issue #62): the item_created / item_updated /
-- item_deactivated / item_reactivated entries written by the triggers on public.items.
-- `supabase test db` runs on the seeded database, so this file creates its own users and items
-- (ids ending in 0062) and asserts only on them. Callers are simulated by pg_temp.keep, which
-- sets the role and the JWT claims like the security matrix does.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin1@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'admin2@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com');
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[12]$';
update public.profiles set role = 'admin', active = false where id::text ~ '-0000000000a3$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b1$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('service_role', 'service_role', '{"role":"service_role"}'),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('admin2', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}'),
  ('inactive_admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  -- the owner role carrying an Admin's claims: writes columns no client can write
  ('admin_as_owner', 'postgres', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  -- the owner role carrying an inactive Admin's claims
  ('inactive_as_owner', 'postgres', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}');

create function pg_temp.item(n int) returns uuid language sql as $$
  select ('10000000-0000-0062-0000-' || lpad(n::text, 12, '0'))::uuid $$;

-- Runs a statement as principal p and keeps it ('ok:<rows>' or 'ERR:<state>').
create function pg_temp.keep(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text; n bigint;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt;
    get diagnostics n = row_count;
    res := 'ok:' || n;
  exception when others then
    res := 'ERR:' || sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

create function pg_temp.entries(n int) returns int language sql as $$
  select count(*)::int from public.audit_log where target_id = pg_temp.item(n) $$;
create function pg_temp.last(n int) returns public.audit_log language sql as $$
  select a from public.audit_log a where a.target_id = pg_temp.item(n)
  order by a.created_at desc, a.id desc limit 1 $$;

-- ---------------------------------------------------------------------------------------
-- The action check
-- ---------------------------------------------------------------------------------------
select lives_ok(format($q$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), %L, 'item', gen_random_uuid(), '{}')$q$, a),
  'the check allows ' || a)
from unnest(array['item_created', 'item_updated', 'item_deactivated', 'item_reactivated']) a;
select lives_ok(format($q$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), %L, 'flag', gen_random_uuid(), '{}')$q$, a),
  'the check still allows ' || a)
from unnest(array['submission_approved', 'submission_rejected', 'stock_adjusted', 'flag_resolved',
  'user_created', 'user_role_changed', 'user_deactivated', 'user_reactivated', 'items_merged']) a;
select throws_ok($$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), 'item_deleted', 'item', gen_random_uuid(), '{}')$$,
  '23514', null, 'an unknown item action is refused');

-- ---------------------------------------------------------------------------------------
-- Create
-- ---------------------------------------------------------------------------------------
select is(pg_temp.keep('admin', format($q$insert into public.items
  (id, name, barcode, unit, reorder_threshold, target_stock, created_by)
  values (%L, 'Tin of milk', null, '400g tin', 12, 40, '00000000-0000-0000-0000-0000000000a1')$q$,
  pg_temp.item(1))), 'ok:1', 'an Admin creates an item');
select is(pg_temp.entries(1), 1, 'one entry for the new item');
select is((pg_temp.last(1)).action, 'item_created', 'the action is item_created');
select is((pg_temp.last(1)).actor_id, '00000000-0000-0000-0000-0000000000a1'::uuid, 'the actor is the Admin');
select is((pg_temp.last(1)).target_type, 'item', 'the target type is item');
select is((pg_temp.last(1)).before, null, 'before is null');
select is((pg_temp.last(1)).after,
  '{"name":"Tin of milk","barcode":null,"unit":"400g tin","reorder_threshold":12,"target_stock":40,"active":true}'::jsonb,
  'after holds the six fields, numbers as JSON numbers and a null barcode as JSON null');
select is(jsonb_typeof((pg_temp.last(1)).after -> 'reorder_threshold'), 'number', 'the threshold is a JSON number');
select is((select count(*)::int from public.audit_log a, jsonb_object_keys(a.after) k
  where a.target_id = pg_temp.item(1) and k in ('created_by', 'selling_price', 'cost_price', 'email')),
  0, 'no created_by, price, cost or e-mail key is recorded');
select is((select count(*)::int from public.audit_log a where a.target_id = pg_temp.item(1)
  and a.after::text like '%@%'), 0, 'no e-mail appears in the entry');

-- ---------------------------------------------------------------------------------------
-- Update: the action is chosen from what changed
-- ---------------------------------------------------------------------------------------
select is(pg_temp.keep('admin2', format($q$update public.items set name = 'Tinned milk' where id = %L$q$,
  pg_temp.item(1))), 'ok:1', 'a second Admin renames the item');
select is((pg_temp.last(1)).action, 'item_updated', 'a rename is item_updated');
select is((pg_temp.last(1)).actor_id, '00000000-0000-0000-0000-0000000000a2'::uuid, 'the actor is the second Admin');
select is((pg_temp.last(1)).before,
  '{"name":"Tin of milk","barcode":null,"unit":"400g tin","reorder_threshold":12,"target_stock":40,"active":true}'::jsonb,
  'before holds all six fields');
select is((pg_temp.last(1)).after,
  '{"name":"Tinned milk","barcode":null,"unit":"400g tin","reorder_threshold":12,"target_stock":40,"active":true}'::jsonb,
  'after holds all six fields');

select pg_temp.keep('admin', format($q$update public.items set barcode = '6001', reorder_threshold = 15
  where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_updated', 'barcode and threshold together are one item_updated');
select is((pg_temp.last(1)).after, '{"name":"Tinned milk","barcode":"6001","unit":"400g tin","reorder_threshold":15,"target_stock":40,"active":true}'::jsonb,
  'the new values are recorded');
select is(pg_temp.entries(1), 3, 'three entries so far');

select pg_temp.keep('admin', format($q$update public.items set unit = '1kg bag', target_stock = 50 where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_updated', 'unit and target stock changes are item_updated');

select pg_temp.keep('admin', format($q$update public.items set active = false where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_deactivated', 'only active -> false is item_deactivated');
select is((pg_temp.last(1)).before -> 'active', 'true'::jsonb, 'deactivated: before.active is true');
select is((pg_temp.last(1)).after -> 'active', 'false'::jsonb, 'deactivated: after.active is false');
select pg_temp.keep('admin', format($q$update public.items set active = true where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_reactivated', 'only active -> true is item_reactivated');
select pg_temp.keep('admin', format($q$update public.items set active = false, name = 'Old milk' where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_updated', 'active together with another field is item_updated');
select pg_temp.keep('admin', format($q$update public.items set active = true, reorder_threshold = 16 where id = %L$q$, pg_temp.item(1)))
  \gset
select is((pg_temp.last(1)).action, 'item_updated', 'reactivating with another field is item_updated');
select is(pg_temp.entries(1), 8, 'eight entries so far');

-- statements that change nothing
select is(pg_temp.keep('admin', format($q$update public.items set name = name where id = %L$q$, pg_temp.item(1))),
  'ok:1', 'a statement that changes nothing succeeds');
select is(pg_temp.keep('admin', format($q$update public.items set name = 'Old milk', active = true,
  barcode = '6001', unit = '1kg bag' where id = %L$q$, pg_temp.item(1))), 'ok:1', 're-saving identical values succeeds');
select is(pg_temp.entries(1), 8, 'neither writes an entry');

-- N rows, N entries
select pg_temp.keep('owner', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Bulk A', 'each', 1, 5), (%L, 'Bulk B', 'each', 1, 5), (%L, 'Bulk C', 'each', 1, 5)$q$,
  pg_temp.item(11), pg_temp.item(12), pg_temp.item(13)))
  \gset
select is(pg_temp.keep('admin', format($q$update public.items set reorder_threshold = 2 where id in (%L, %L, %L)$q$,
  pg_temp.item(11), pg_temp.item(12), pg_temp.item(13))), 'ok:3', 'a statement updates three rows');
select is((select count(*)::int from public.audit_log where action = 'item_updated'
  and target_id in (pg_temp.item(11), pg_temp.item(12), pg_temp.item(13))), 3, 'three entries');
select is((select count(distinct target_id)::int from public.audit_log where action = 'item_updated'
  and target_id in (pg_temp.item(11), pg_temp.item(12), pg_temp.item(13))), 3, 'one per item');

-- ---------------------------------------------------------------------------------------
-- Who is not audited
-- ---------------------------------------------------------------------------------------
select is(pg_temp.keep('buyer', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock, created_by)
  values (%L, 'Buyer item', 'each', 0, 0, '00000000-0000-0000-0000-0000000000b1')$q$, pg_temp.item(2))),
  'ok:1', 'a Buyer creates an item');
select is(pg_temp.entries(2), 0, 'a Buyer insert writes no entry');
select is(pg_temp.keep('buyer', format($q$update public.items set name = 'Buyer edit' where id = %L$q$, pg_temp.item(2))),
  'ok:0', 'a Buyer cannot update');
select is(pg_temp.entries(2), 0, 'a Buyer update writes no entry');
select is(pg_temp.keep('cashier', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Cashier item', 'each', 1, 5)$q$, pg_temp.item(3))), 'ERR:42501', 'a Cashier cannot insert');
select is(pg_temp.keep('cashier', format($q$update public.items set name = 'x' where id = %L$q$, pg_temp.item(1))),
  'ok:0', 'a Cashier updates nothing');
select is(pg_temp.keep('inactive_admin', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Inactive item', 'each', 1, 5)$q$, pg_temp.item(4))), 'ERR:42501', 'an inactive Admin cannot insert');
select is(pg_temp.keep('inactive_admin', format($q$update public.items set name = 'x' where id = %L$q$, pg_temp.item(1))),
  'ok:0', 'an inactive Admin updates nothing');
select is(pg_temp.entries(3) + pg_temp.entries(4), 0, 'no entry for the refused inserts');
select is(pg_temp.keep('service_role', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Service item', 'each', 1, 5)$q$, pg_temp.item(5))), 'ok:1', 'service_role inserts an item');
select is(pg_temp.keep('service_role', format($q$update public.items set name = 'Service edit' where id = %L$q$, pg_temp.item(5))),
  'ok:1', 'service_role updates it');
select is(pg_temp.keep('owner', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Owner item', 'each', 1, 5)$q$, pg_temp.item(6))), 'ok:1', 'the owner inserts an item');
select is(pg_temp.keep('owner', format($q$update public.items set name = 'Owner edit' where id = %L$q$, pg_temp.item(6))),
  'ok:1', 'the owner updates it');
select is(pg_temp.entries(5) + pg_temp.entries(6), 0, 'service_role and the owner (no auth.uid) write no entries');
select is(pg_temp.keep('inactive_as_owner', format($q$update public.items set name = 'Inactive edit' where id = %L$q$, pg_temp.item(6))),
  'ok:1', 'an edit that reaches the trigger with an inactive Admin identity succeeds');
select is(pg_temp.entries(6), 0, 'and writes no entry');

-- ---------------------------------------------------------------------------------------
-- Columns that are not an item edit
-- ---------------------------------------------------------------------------------------
select pg_temp.keep('owner', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Survivor', 'each', 1, 5), (%L, 'Duplicate', 'each', 1, 5)$q$, pg_temp.item(7), pg_temp.item(8)))
  \gset
select is(pg_temp.keep('admin_as_owner', format($q$update public.items set created_by = '00000000-0000-0000-0000-0000000000a2'
  where id = %L$q$, pg_temp.item(7))), 'ok:1', 'created_by changes');
select is(pg_temp.keep('admin_as_owner', format($q$update public.items set created_at = now() - interval '1 day'
  where id = %L$q$, pg_temp.item(7))), 'ok:1', 'created_at changes');
select is(pg_temp.entries(7), 0, 'created_by and created_at alone write nothing');
select is(pg_temp.keep('admin_as_owner', format($q$update public.items set active = false, merged_into = %L where id = %L$q$,
  pg_temp.item(7), pg_temp.item(8))), 'ok:1', 'merged_into changes (with active, as a merge does)');
select is(pg_temp.entries(8), 0, 'a merged_into change writes nothing');

-- ---------------------------------------------------------------------------------------
-- The merge does not double-log
-- ---------------------------------------------------------------------------------------
select pg_temp.keep('owner', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Keep', 'each', 1, 5), (%L, 'Dupe', 'each', 1, 5)$q$, pg_temp.item(9), pg_temp.item(10)))
  \gset
select is(pg_temp.keep('admin', format($q$select public.admin_merge_items(%L, %L)$q$, pg_temp.item(9), pg_temp.item(10))),
  'ok:1', 'an Admin merges two items');
select is((select count(*)::int from public.audit_log where action = 'items_merged'
  and target_id = pg_temp.item(9)), 1, 'exactly one items_merged entry');
select is((select count(*)::int from public.audit_log where action like 'item\_%'
  and target_id in (pg_temp.item(9), pg_temp.item(10))), 0, 'no item_* entry for the survivor or the duplicate');

-- ---------------------------------------------------------------------------------------
-- Atomicity
-- ---------------------------------------------------------------------------------------
create function public.zz_audit_boom() returns trigger language plpgsql as $$
begin raise exception 'audit is down' using errcode = 'XX062'; end $$;
create trigger zz_audit_boom before insert on public.audit_log
  for each row execute function public.zz_audit_boom();
select is(pg_temp.keep('admin', format($q$insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values (%L, 'Boom', 'each', 1, 5)$q$, pg_temp.item(20))), 'ERR:XX062', 'the insert fails when the audit insert fails');
select is((select count(*)::int from public.items where id = pg_temp.item(20)), 0, 'the item was not created');
select is(pg_temp.keep('admin', format($q$update public.items set name = 'Boom' where id = %L$q$, pg_temp.item(11))),
  'ERR:XX062', 'the update fails when the audit insert fails');
select is((select name from public.items where id = pg_temp.item(11)), 'Bulk A', 'the item is unchanged');
drop trigger zz_audit_boom on public.audit_log;
drop function public.zz_audit_boom();

-- Rejected edits leave no entry (item 12 has one entry from the three-row update).
select is(pg_temp.keep('admin', format($q$update public.items set barcode = '6001' where id = %L$q$, pg_temp.item(12))),
  'ERR:23505', 'a duplicate barcode is rejected');
select is(pg_temp.keep('admin', format($q$update public.items set target_stock = 0, reorder_threshold = 5 where id = %L$q$, pg_temp.item(12))),
  'ERR:23514', 'a target below the threshold is rejected');
select is(pg_temp.keep('admin', format($q$insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock)
  values (%L, 'Dup barcode', '6001', 'each', 1, 5)$q$, pg_temp.item(21))), 'ERR:23505', 'a duplicate barcode insert is rejected');
select is(pg_temp.entries(12), 1, 'item 12 has only its earlier entry');
select is(pg_temp.entries(21), 0, 'the rejected insert left no entry');

-- ---------------------------------------------------------------------------------------
-- The other items triggers still run, and the entries are append-only
-- ---------------------------------------------------------------------------------------
select is((select count(*)::int from public.item_price_state where item_id = pg_temp.item(1)), 1,
  'item_price_state still has its row for an Admin-created item');
select throws_ok(format($q$update public.audit_log set action = 'item_updated' where target_id = %L$q$, pg_temp.item(1)),
  '23000', null, 'an item entry cannot be updated');
select throws_ok(format($q$delete from public.audit_log where target_id = %L$q$, pg_temp.item(1)),
  '23000', null, 'an item entry cannot be deleted');

select * from finish();
rollback;
