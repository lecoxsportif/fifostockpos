begin;
select plan(74);

-- Merge duplicate items (issue #58): admin_merge_items, items.merged_into, the redirect of late
-- submissions and the items_merged audit entry. `supabase test db` runs on the seeded
-- database, so this file creates its own users, items, batches and submissions (ids ending in
-- 0058), asserts only on them and never touches the seed rows. Callers are simulated with
-- pg_temp.mg / pg_temp.run, which set the role and the JWT claims like the matrix does.
-- The two-session proof (an approval running during a merge) is scripts/merge-concurrency-e2e.mjs.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('inactive_admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  ('no_role', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}'),
  ('anon', 'anon', '{"role":"anon"}');

create function pg_temp.item(n int) returns uuid language sql as $$
  select ('10000000-0000-0058-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(k int) returns uuid language sql as $$
  select ('30000000-0000-0058-0000-' || lpad(k::text, 12, '0'))::uuid $$;
create function pg_temp.sid(k int) returns uuid language sql as $$
  select ('20000000-0000-0058-0000-' || lpad(k::text, 12, '0'))::uuid $$;

create function pg_temp.mkitem(n int, nm text, bc text default null, thr numeric default 5,
  tgt numeric default 20, act boolean default true) returns void language sql as $$
  insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active)
  values (pg_temp.item(n), nm, bc, '400g tin', thr, tgt, act) $$;
-- Batch k of item n: approved on the given day (null = never approved), selling price sp.
create function pg_temp.mkbatch(k int, n int, appr text, sp numeric, purchased numeric,
  remaining numeric, st text, src int default null) returns void language sql as $$
  insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price,
    quantity_purchased, quantity_remaining, status, approved_at)
  values (pg_temp.bid(k), pg_temp.item(n), case when src is null then null else pg_temp.sid(src) end,
    sp - 10, sp, purchased, remaining, st::public.batch_status, appr::timestamptz) $$;
create function pg_temp.mksub(k int, n int, st text default 'pending') returns void language sql as $$
  insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, status)
  values (pg_temp.sid(k), 'melchior', pg_temp.item(n), 5, 40,
    '00000000-0000-0000-0000-0000000000b1', '2026-02-01 10:00:00+00', st::public.submission_status) $$;

-- Calls admin_merge_items as principal p (a successful call stays; a failed one is rolled
-- back to its own savepoint). Returns 'ok' or 'ERR:<state>:<message>'.
create function pg_temp.mg(p text, s uuid, d uuid) returns text language plpgsql as $f$
declare pc record; res text;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    perform public.admin_merge_items(s, d);
    res := 'ok';
  exception when others then
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;
-- Runs any statement as principal p and keeps it ('ok:<rows>' or 'ERR:<state>:<message>').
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
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;
-- Hash of the whole state a merge may change.
create function pg_temp.world() returns text language sql as $$
  select md5(
    coalesce((select string_agg(to_jsonb(i)::text, '|' order by i.id) from public.items i), '') ||
    coalesce((select string_agg(to_jsonb(b)::text, '|' order by b.id) from public.inventory_batches b), '') ||
    coalesce((select string_agg(to_jsonb(s)::text, '|' order by s.id) from public.purchase_submissions s), '') ||
    coalesce((select string_agg(to_jsonb(p)::text, '|' order by p.item_id) from public.item_price_state p), '') ||
    (select count(*)::text from public.audit_log)) $$;
-- Hash of the rows with these ids without the item_id column.
create function pg_temp.rows_wo_item(tbl text, ids uuid[]) returns text language plpgsql as $f$
declare r text;
begin
  execute format($q$select coalesce(md5(string_agg((to_jsonb(t) - 'item_id')::text, '|' order by t.id)), '')
    from public.%I t where t.id = any($1)$q$, tbl) into r using ids;
  return r;
end $f$;
create function pg_temp.hist() returns text language sql as $$
  select md5(
    coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.sale_lines x), '') ||
    coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.sale_line_id, x.batch_id) from public.sale_line_allocations x), '') ||
    coalesce((select string_agg(to_jsonb(x)::text, '|' order by x.id) from public.refunds x), '')) $$;
create function pg_temp.bi(n int) returns uuid[] language sql as $$
  select coalesce(array_agg(id order by id), '{}') from public.inventory_batches where item_id = pg_temp.item(n) $$;
create function pg_temp.si(n int) returns uuid[] language sql as $$
  select coalesce(array_agg(id order by id), '{}') from public.purchase_submissions where item_id = pg_temp.item(n) $$;
create function pg_temp.nact(n int) returns bigint language sql as $$
  select count(*) from public.inventory_batches
  where item_id = pg_temp.item(n) and status = 'active' and approved_at is not null and quantity_remaining > 0 $$;
create function pg_temp.naudit(n int) returns bigint language sql as $$
  select count(*) from public.audit_log where action = 'items_merged' and target_id = pg_temp.item(n) $$;

-- ---------------------------------------------------------------------------------------
-- Fixture 1: S = item 1, D = item 2.
-- S: 1 Jan (price 50, active) and 2 Mar (price 60). D: 15 Feb (price 55, queued, with a source
-- submission) and one never-approved batch, plus two pending submissions. A sale of 2 of D
-- (drawn from its 15 Feb batch) is history that must stay on D.
-- ---------------------------------------------------------------------------------------
select pg_temp.mkitem(1, 'S58-Keep', 'BC58-S', 5, 20);
select pg_temp.mkitem(2, 'S58-Dup', 'BC58-D', 3, 9);
select pg_temp.mksub(3, 2, 'approved');
select pg_temp.mkbatch(1, 1, '2026-01-01 00:00:00+00', 50, 10, 10, 'active');
select pg_temp.mkbatch(2, 1, '2026-03-02 00:00:00+00', 60, 10, 10, 'queued');
select pg_temp.mkbatch(3, 2, '2026-02-15 00:00:00+00', 55, 8, 8, 'queued', 3);
select pg_temp.mkbatch(4, 2, null, 70, 3, 3, 'queued');
select pg_temp.mksub(1, 2);
select pg_temp.mksub(2, 2);
insert into public.shifts (id, cashier_id, opened_at, opening_float)
values ('c0000000-0000-0058-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
values ('a0000000-0000-0058-0000-000000000001', '00000000-0000-0000-0000-0000000000c1',
  'c0000000-0000-0058-0000-000000000001', '2026-11-14 10:00:00+00', 'cash');
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('b0000000-0000-0058-0000-000000000001', 'a0000000-0000-0058-0000-000000000001', pg_temp.item(2), 2, 55);

-- The sale activated D's batch; put it back to queued so the merge has no status to change.
update public.inventory_batches set status = 'queued' where id = pg_temp.bid(3);

create temp table fx1 as select
  pg_temp.bi(2) as dbatches, pg_temp.si(2) as dsubs,
  pg_temp.rows_wo_item('inventory_batches', pg_temp.bi(2)) as bhash,
  pg_temp.rows_wo_item('purchase_submissions', pg_temp.si(2)) as shash,
  pg_temp.rows_wo_item('inventory_batches', pg_temp.bi(1)) as sbhash,
  (select count(*) from public.inventory_batches) as nb,
  (select count(*) from public.purchase_submissions) as ns,
  (select md5((to_jsonb(i))::text) from public.items i where i.id = pg_temp.item(1)) as shash0,
  (select sum(quantity_remaining) from public.inventory_batches
    where item_id in (pg_temp.item(1), pg_temp.item(2)) and approved_at is not null and quantity_remaining > 0) as total,
  pg_temp.hist() as hist;

select is((select cardinality(dbatches) from fx1), 2, 'fixture: D has two batches');
select is((select cardinality(dsubs) from fx1), 3, 'fixture: D has three submissions (two pending, one approved)');

-- Not yet merged: the world does not change when the merge is refused (checked further down).
select is(pg_temp.mg('admin', pg_temp.item(1), pg_temp.item(2)), 'ok', 'the Admin merges D into S');

-- A. what moved
select is(pg_temp.bi(2), '{}'::uuid[], 'D has no batch left');
select is(pg_temp.si(2), '{}'::uuid[], 'D has no submission left');
select is(pg_temp.rows_wo_item('inventory_batches', (select dbatches from fx1)), (select bhash from fx1),
  'the moved batches changed in no other column (quantities, status, approved_at, prices)');
select is(pg_temp.rows_wo_item('purchase_submissions', (select dsubs from fx1)), (select shash from fx1),
  'the moved submissions changed in no other column');
select is((select count(*) from public.inventory_batches), (select nb from fx1), 'the batch row count is unchanged');
select is((select count(*) from public.purchase_submissions), (select ns from fx1), 'the submission row count is unchanged');
select is((select count(*) from public.inventory_batches where item_id = pg_temp.item(1)
    and id = any((select dbatches from fx1)::uuid[])), 2::bigint, 'both batches of D are on S now');
select is((select count(*) from public.purchase_submissions where item_id = pg_temp.item(1)
    and id = any((select dsubs from fx1)::uuid[])), 3::bigint, 'all three submissions of D are on S now');
select is((select source_submission_id from public.inventory_batches where id = pg_temp.bid(3)), pg_temp.sid(3),
  'source_submission_id is kept');

-- Merged FIFO
select is((select string_agg(b.id::text, ',' order by b.approved_at, b.id)
    from public.inventory_batches b where b.item_id = pg_temp.item(1) and b.approved_at is not null),
  pg_temp.bid(1) || ',' || pg_temp.bid(3) || ',' || pg_temp.bid(2),
  'the counted batches of S are in the order 1 Jan, 15 Feb, 2 Mar');
select is((select current_price from public.item_price_state where item_id = pg_temp.item(1)), 50::numeric,
  'item_price_state of S shows the oldest price (50)');
select is((select (pg_temp.keep('admin', format('select 1 from public.item_prices where id = %L and current_price = 50 and stock_state = $$ok$$', pg_temp.item(1))))), 'ok:1',
  'item_prices of S (read as the Admin) shows the oldest price (50) and state ok');
select is((select sum(quantity_remaining) from public.inventory_batches
    where item_id = pg_temp.item(1) and approved_at is not null and quantity_remaining > 0), (select total from fx1),
  'the stock of S equals the sum of both items before');
select is((select stock_state from public.item_price_state where item_id = pg_temp.item(1)), 'ok', 'S stock state is ok');
select is(pg_temp.nact(1), 1::bigint, 'exactly one counted batch of S is active');
select is((select status::text from public.inventory_batches where id = pg_temp.bid(1)), 'active',
  'the oldest batch (1 Jan) is the active one');

-- D afterwards, S unchanged, history unchanged
select is((select (i.active, i.merged_into, i.name, i.barcode, i.unit)::text from public.items i where i.id = pg_temp.item(2)),
  '(f,' || pg_temp.item(1) || ',S58-Dup,BC58-D,"400g tin")', 'D: inactive, merged_into S, name barcode unit unchanged');
select is((select stock_state from public.item_price_state where item_id = pg_temp.item(2)), 'out', 'D has stock state out');
select is((select current_price from public.item_price_state where item_id = pg_temp.item(2)), null, 'D has no current price');
select is((select md5((to_jsonb(i))::text) from public.items i where i.id = pg_temp.item(1)), (select shash0 from fx1),
  'S row (name, unit, barcode, thresholds, active) is unchanged');
select is(pg_temp.hist(), (select hist from fx1), 'sale_lines, allocations and refunds are unchanged');
select is((select item_id from public.sale_lines where id = 'b0000000-0000-0058-0000-000000000001'), pg_temp.item(2),
  'the sale line is still on D');

-- Audit: one entry, exact ids
select is(pg_temp.naudit(1), 1::bigint, 'exactly one items_merged entry');
select is((select a.before -> 'duplicate' ->> 'name' from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  'S58-Dup', 'audit before holds the duplicate item');
select is((select a.before -> 'survivor' ->> 'name' from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  'S58-Keep', 'audit before holds the survivor item');
select is((select a.before -> 'duplicate' ->> 'active' from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  'true', 'audit before: the duplicate was active');
select is((select a.after -> 'duplicate' ->> 'merged_into' from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  pg_temp.item(1)::text, 'audit after: the duplicate points at the survivor');
select is((select array(select jsonb_array_elements_text(a.before -> 'batch_ids'))::uuid[]
    from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  (select dbatches from fx1), 'audit before lists the exact moved batch ids');
select is((select array(select jsonb_array_elements_text(a.after -> 'submission_ids'))::uuid[]
    from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  (select dsubs from fx1), 'audit after lists the exact moved submission ids');
select is((select (a.after ->> 'batches_moved') || '/' || (a.after ->> 'submissions_moved')
    from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  '2/3', 'audit after holds the counts');
select is((select a.actor_id from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(1)),
  '00000000-0000-0000-0000-0000000000a1'::uuid, 'the actor is the Admin');
select throws_ok($$update public.audit_log set action = 'flag_resolved' where action = 'items_merged'$$,
  '23000', 'audit_log is append-only', 'the entry cannot be updated');
select throws_ok($$delete from public.audit_log where action = 'items_merged'$$,
  '23000', 'audit_log is append-only', 'the entry cannot be deleted');

-- A sale of S spanning the three batches drains them in FIFO order.
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
values ('a0000000-0000-0058-0000-000000000002', '00000000-0000-0000-0000-0000000000c1',
  'c0000000-0000-0058-0000-000000000001', '2026-11-14 11:00:00+00', 'cash');
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('b0000000-0000-0058-0000-000000000002', 'a0000000-0000-0058-0000-000000000002', pg_temp.item(1), 25, 50);
select is((select string_agg(a.batch_id::text || ':' || a.quantity::text, ',' order by a.unit_price_expected, a.batch_id)
    from public.sale_line_allocations a where a.sale_line_id = 'b0000000-0000-0058-0000-000000000002'),
  pg_temp.bid(1) || ':10,' || pg_temp.bid(3) || ':6,' || pg_temp.bid(2) || ':9',
  'a sale of 25 drains 1 Jan (10), 15 Feb (6 left) and 2 Mar (9) in that order');

-- ---------------------------------------------------------------------------------------
-- Late submissions (D5)
-- ---------------------------------------------------------------------------------------
select is(pg_temp.keep('buyer', format($$insert into public.purchase_submissions
  (id, mode, item_id, quantity, unit_cost, captured_at) values (%L, 'melchior', %L, 4, 45, now())$$,
  pg_temp.sid(11), pg_temp.item(2))), 'ok:1', 'a Buyer inserts a late submission for the retired D');
select is((select item_id from public.purchase_submissions where id = pg_temp.sid(11)), pg_temp.item(1),
  'the late submission is stored for the survivor S');
select pg_temp.mkitem(12, 'S58-Plain');
select is(pg_temp.keep('buyer', format($$insert into public.purchase_submissions
  (id, mode, item_id, quantity, unit_cost, captured_at) values (%L, 'melchior', %L, 4, 45, now())$$,
  pg_temp.sid(12), pg_temp.item(12))), 'ok:1', 'a Buyer inserts a submission for an unmerged item');
select is((select item_id from public.purchase_submissions where id = pg_temp.sid(12)), pg_temp.item(12),
  'a submission for an unmerged item is untouched');
select is((select (pg_temp.keep('admin', format('select public.approve_submission(%L, 150)', pg_temp.sid(11))))), 'ok:1',
  'the Admin approves the late submission');
select is((select item_id from public.inventory_batches where source_submission_id = pg_temp.sid(11)), pg_temp.item(1),
  'the batch is created on S');

-- ---------------------------------------------------------------------------------------
-- The guard: merged_into is not writable by a client
-- ---------------------------------------------------------------------------------------
select is(pg_temp.keep('admin', format('update public.items set merged_into = %L where id = %L', pg_temp.item(1), pg_temp.item(12))),
  'ERR:42501:permission denied for table items', 'an Admin cannot set merged_into directly');
select is(pg_temp.keep('admin', format('update public.items set merged_into = null where id = %L', pg_temp.item(2))),
  'ERR:42501:permission denied for table items', 'an Admin cannot clear merged_into directly');
select is(pg_temp.keep('admin', format('update public.items set active = true where id = %L', pg_temp.item(2))),
  'ERR:23514:new row for relation "items" violates check constraint "items_merged_into_inactive"',
  'an Admin cannot reactivate a retired item');
select is(pg_temp.keep('buyer', format($$insert into public.items (id, name, unit, created_by, merged_into)
  values (gen_random_uuid(), 'x', '1', '00000000-0000-0000-0000-0000000000b1', %L)$$, pg_temp.item(1))),
  'ERR:42501:permission denied for table items', 'a Buyer cannot create an item with merged_into');

-- ---------------------------------------------------------------------------------------
-- Empty duplicate
-- ---------------------------------------------------------------------------------------
select pg_temp.mkitem(3, 'S58-Keep2');
select pg_temp.mkitem(4, 'S58-EmptyDup');
select is(pg_temp.mg('admin', pg_temp.item(3), pg_temp.item(4)), 'ok', 'a duplicate with no batches and no submissions merges');
select is((select (a.after ->> 'batches_moved') || '/' || (a.after ->> 'submissions_moved')
    from public.audit_log a where a.action = 'items_merged' and a.target_id = pg_temp.item(3)), '0/0', 'the audit counts are 0');

-- ---------------------------------------------------------------------------------------
-- Refusals change nothing
-- ---------------------------------------------------------------------------------------
select pg_temp.mkitem(5, 'S58-Inactive', null, 5, 20, false);
select pg_temp.mkitem(6, 'S58-Other');
create temp table w as select pg_temp.world() as h;
select is(pg_temp.mg('admin', pg_temp.item(6), pg_temp.item(6)), 'ERR:22023:an item cannot be merged into itself', 'S equals D is refused');
select is(pg_temp.mg('admin', '99999999-0000-0000-0000-000000000058', pg_temp.item(6)),
  'ERR:P0002:item 99999999-0000-0000-0000-000000000058 not found', 'an unknown survivor is refused');
select is(pg_temp.mg('admin', pg_temp.item(6), '99999999-0000-0000-0000-000000000058'),
  'ERR:P0002:item 99999999-0000-0000-0000-000000000058 not found', 'an unknown duplicate is refused');
select is(pg_temp.mg('admin', pg_temp.item(6), pg_temp.item(2)), 'ERR:55000:item ' || pg_temp.item(2) || ' is already merged into another item',
  'a duplicate that is already merged is refused');
select is(pg_temp.mg('admin', pg_temp.item(2), pg_temp.item(6)), 'ERR:55000:item ' || pg_temp.item(2) || ' is already merged into another item',
  'a survivor that is already merged is refused');
select is(pg_temp.mg('admin', pg_temp.item(5), pg_temp.item(6)), 'ERR:55000:item ' || pg_temp.item(5) || ' is inactive and cannot be the item that stays',
  'an inactive survivor is refused');
select is(pg_temp.mg('admin', null, pg_temp.item(6)), 'ERR:22023:both items are required', 'a null id is refused');
select is(pg_temp.mg('cashier', pg_temp.item(6), pg_temp.item(12)), 'ERR:42501:only an active admin can merge items', 'a Cashier is refused');
select is(pg_temp.mg('buyer', pg_temp.item(6), pg_temp.item(12)), 'ERR:42501:only an active admin can merge items', 'a Buyer is refused');
select is(pg_temp.mg('inactive_admin', pg_temp.item(6), pg_temp.item(12)), 'ERR:42501:only an active admin can merge items', 'an inactive Admin is refused');
select is(pg_temp.mg('no_role', pg_temp.item(6), pg_temp.item(12)), 'ERR:42501:only an active admin can merge items', 'a user with no role is refused');
select is(pg_temp.mg('anon', pg_temp.item(6), pg_temp.item(12)), 'ERR:42501:permission denied for function admin_merge_items', 'anon is refused');
select is(pg_temp.world(), (select h from w), 'after all the refusals nothing changed (items, batches, submissions, price state, audit)');

-- A failing audit write fails the whole merge.
select pg_temp.mkitem(7, 'S58-AuditS');
select pg_temp.mkitem(8, 'S58-AuditD');
select pg_temp.mkbatch(7, 8, '2026-01-01 00:00:00+00', 50, 5, 5, 'active');
create temp table w2 as select pg_temp.world() as h;
alter table public.audit_log add constraint zz_no_merge check (action <> 'items_merged') not valid;
select is(pg_temp.mg('admin', pg_temp.item(7), pg_temp.item(8)), 'ERR:23514:new row for relation "audit_log" violates check constraint "zz_no_merge"',
  'a failing audit write fails the merge');
alter table public.audit_log drop constraint zz_no_merge;
select is(pg_temp.world(), (select h from w2), 'and nothing was moved, retired or logged');

-- ---------------------------------------------------------------------------------------
-- No chains: D into S, then S into T
-- ---------------------------------------------------------------------------------------
select pg_temp.mkitem(21, 'S58-T');
select pg_temp.mkitem(22, 'S58-ChainS');
select pg_temp.mkitem(23, 'S58-ChainD');
select pg_temp.mkbatch(21, 22, '2026-01-01 00:00:00+00', 50, 5, 5, 'active');
select pg_temp.mkbatch(22, 23, '2026-01-02 00:00:00+00', 55, 5, 5, 'active');
select pg_temp.mkbatch(23, 21, '2026-01-03 00:00:00+00', 60, 5, 5, 'active');
select is(pg_temp.mg('admin', pg_temp.item(22), pg_temp.item(23)), 'ok', 'chain: D is merged into S');
select is(pg_temp.mg('admin', pg_temp.item(21), pg_temp.item(22)), 'ok', 'chain: S is then merged into T');
select is((select merged_into from public.items where id = pg_temp.item(23)), pg_temp.item(21), 'chain: D now points at T, not at S');
select is((select merged_into from public.items where id = pg_temp.item(22)), pg_temp.item(21), 'chain: S points at T');
select is(pg_temp.bi(21), array[pg_temp.bid(21), pg_temp.bid(22), pg_temp.bid(23)]::uuid[], 'chain: all batches ended on T');
select is(pg_temp.nact(21), 1::bigint, 'chain: exactly one active batch on T');
select is((select count(*) from public.items i where i.merged_into in (select id from public.items where merged_into is not null)),
  0::bigint, 'chain: no item points at an item that is itself merged');

-- ---------------------------------------------------------------------------------------
-- Two active batches (one per item): the oldest ends up active, the other is demoted.
-- ---------------------------------------------------------------------------------------
select pg_temp.mkitem(31, 'S58-ActS');
select pg_temp.mkitem(32, 'S58-ActD');
select pg_temp.mkbatch(31, 31, '2026-03-01 00:00:00+00', 60, 5, 5, 'active');
select pg_temp.mkbatch(32, 32, '2026-01-01 00:00:00+00', 50, 5, 5, 'active');
select is(pg_temp.mg('admin', pg_temp.item(31), pg_temp.item(32)), 'ok', 'two active batches: merge succeeds');
select is((select string_agg(b.status::text, ',' order by b.approved_at) from public.inventory_batches b where b.item_id = pg_temp.item(31)),
  'active,queued', 'two active batches: the oldest is active, the other queued');
select is((select current_price from public.item_price_state where item_id = pg_temp.item(31)), 50::numeric,
  'two active batches: the price is the oldest one');

select * from finish();
rollback;
