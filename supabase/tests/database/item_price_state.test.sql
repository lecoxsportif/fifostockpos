begin;
select plan(89);

-- item_price_state (issue #128): a real table holding every item's current price and stock state,
-- kept equal to the item_prices view (#17) by triggers. Fixtures as the postgres superuser; the
-- real writers (Admin, Buyer, Cashier) run as the signed-in roles. `supabase test db` runs on the
-- seeded database, so nothing here assumes an empty one: checks compare whole sets or use ids
-- this file created.

-- The security migration (#16) removes the PUBLIC execute default on new functions, so
-- temporary helpers called while a role is set must be granted back.
alter default privileges for role postgres grant execute on functions to public;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
-- Sale 1 belongs to cashier c1, on a real open shift (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'cash');

-- Helpers (temporary, postgres only).
create function pg_temp.item(n int) returns uuid language sql as $$ select ('10000000-0000-0128-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(n int, k int) returns uuid language sql as $$ select ('30000000-0000-0128-' || lpad(k::text, 4, '0') || '-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.line(n int) returns uuid language sql as $$ select ('b0000000-0000-0128-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.mk(n int, thr numeric default 0, act boolean default true) returns void language sql as $$
  insert into public.items (id, name, unit, reorder_threshold, target_stock, active)
  values (pg_temp.item(n), 'S128-' || lpad(n::text, 3, '0'), 'tin', thr, 1000, act) $$;
-- Batch k of item n: selling price, remaining, approved_at (null = not approved), status.
create function pg_temp.bt(n int, k int, price numeric, rem numeric, appr text, st text) returns void language sql as $$
  insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
  values (pg_temp.bid(n, k), pg_temp.item(n), 50, price, 100, rem, st::public.batch_status, appr::timestamptz) $$;
-- Sets the caller: '' = no user, else a user id suffix.
create function pg_temp.who(u text) returns void language sql as $$
  select set_config('request.jwt.claims', case u when '' then '' else '{"sub":"00000000-0000-0000-0000-0000000000' || u || '","role":"authenticated"}' end, true) $$;
-- The row of item n as 'price/state' (null price shows as 'null'), or 'none'.
create function pg_temp.ps(n int) returns text language sql as $$
  select coalesce((select coalesce(s.current_price::text, 'null') || '/' || s.stock_state
    from public.item_price_state s where s.item_id = pg_temp.item(n)), 'none') $$;
create function pg_temp.ctid_of(n int) returns text language sql as $$
  select coalesce((select s.ctid::text from public.item_price_state s where s.item_id = pg_temp.item(n)), 'none') $$;
create function pg_temp.upd_of(n int) returns timestamptz language sql as $$
  select s.updated_at from public.item_price_state s where s.item_id = pg_temp.item(n) $$;
-- The three checks of the issue. Returns 'ok' or what differs.
--  (1) active items: the table equals item_prices read as an active Admin (whole sets);
--  (2) every item, inactive included: the table equals a literal query on batches and items;
--  (3) one row per item.
create function pg_temp.diff() returns text language plpgsql as $f$
declare
  v_view text; v_tab text; v_lit text; v_all text; n_items bigint; n_rows bigint;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
  execute 'set local role authenticated';
  select coalesce(string_agg(p.id || '|' || coalesce(p.current_price::text, 'null') || '|' || p.stock_state, ',' order by p.id), '')
    into v_view from public.item_prices p;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  select coalesce(string_agg(s.item_id || '|' || coalesce(s.current_price::text, 'null') || '|' || s.stock_state, ',' order by s.item_id), '')
    into v_tab from public.item_price_state s join public.items i on i.id = s.item_id where i.active;
  select coalesce(string_agg(s.item_id || '|' || coalesce(s.current_price::text, 'null') || '|' || s.stock_state, ',' order by s.item_id), '')
    into v_all from public.item_price_state s;
  select coalesce(string_agg(i.id || '|' ||
      coalesce((select b.selling_price::text from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0
        order by b.approved_at, b.id limit 1), 'null') || '|' ||
      case
        when coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
          where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) = 0 then 'out'
        when coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
          where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) < i.reorder_threshold then 'low'
        else 'ok' end, ',' order by i.id), '')
    into v_lit from public.items i;
  select count(*) into n_items from public.items;
  select count(*) into n_rows from public.item_price_state;
  if v_view <> v_tab then return 'view differs: ' || v_view || ' <> ' || v_tab; end if;
  if v_all <> v_lit then return 'literal differs: ' || v_all || ' <> ' || v_lit; end if;
  if n_items <> n_rows then return 'row count ' || n_rows || ' <> items ' || n_items; end if;
  return 'ok';
end $f$;

-- ---------------------------------------------------------------------------------------
-- Table, columns, access (A and D)
-- ---------------------------------------------------------------------------------------
select has_table('public', 'item_price_state', 'item_price_state exists');
select is((select string_agg(column_name || ' ' || data_type || ' ' || is_nullable, ', ' order by ordinal_position)
  from information_schema.columns where table_schema = 'public' and table_name = 'item_price_state'),
  'item_id uuid NO, current_price numeric YES, stock_state text NO, updated_at timestamp with time zone NO',
  'exactly the four columns in order, with types and nullability');
select is((select column_default from information_schema.columns
  where table_schema = 'public' and table_name = 'item_price_state' and column_name = 'updated_at'),
  'now()', 'updated_at defaults to now()');
select col_is_pk('public', 'item_price_state', 'item_id', 'item_id is the primary key');
select is((select confdeltype::text || ':' || confrelid::regclass::text from pg_constraint
  where conrelid = 'public.item_price_state'::regclass and contype = 'f'),
  'c:items', 'item_id references items on delete cascade');
select is_empty($$ select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'item_price_state'
    and column_name ~ 'cost|quantity|stock$|batch|threshold|target|margin|profit' $$,
  'no column name matches cost, quantity, stock, batch, threshold, target, margin or profit');
select pg_temp.mk(1);
select throws_ok(
  $$ update public.item_price_state set stock_state = 'full' where item_id = '10000000-0000-0128-0000-000000000001' $$,
  '23514', null, 'stock_state accepts only ok, low or out');
select ok((select relrowsecurity from pg_class where oid = 'public.item_price_state'::regclass), 'RLS is on');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'item_price_state'),
  0, 'no policy exists');
select is_empty($$ select r, p from unnest(array['anon', 'authenticated']) r,
  unnest(array['select','insert','update','delete','truncate','references','trigger']) p
  where has_table_privilege(r, 'public.item_price_state', p) $$,
  'anon and authenticated have no privilege of any kind on the table');
select is_empty($$ select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  where c.oid = 'public.item_price_state'::regclass and a.grantee = 0 $$,
  'PUBLIC has no privilege on the table');
select ok(has_table_privilege('service_role', 'public.item_price_state', 'select'), 'service_role can read the table');
-- #22 publishes it, for PowerSync only.
select is((select string_agg(pubname::text, ',') from pg_publication_tables where tablename = 'item_price_state'),
  'powersync', 'the table is in the powersync publication and no other');
select is_empty($$ select 1 from pg_publication where pubname = 'powersync' and puballtables $$,
  'the powersync publication is not FOR ALL TABLES');

-- Functions
select is((select count(*)::int from pg_proc where oid in (
  'public.item_price_state_refresh(uuid)'::regprocedure, 'public.item_price_state_sync()'::regprocedure)
  and prosecdef and proconfig = array['search_path=""']),
  2, 'both functions are security definer with an empty search_path');
select is_empty($$ select f, r from unnest(array['public.item_price_state_refresh(uuid)', 'public.item_price_state_sync()']) f,
  unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f::regprocedure, 'execute') $$,
  'anon and authenticated cannot execute either function');
select is_empty($$ select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.proname in ('item_price_state_refresh', 'item_price_state_sync') and a.grantee = 0 $$,
  'PUBLIC cannot execute either function');
select function_returns('public', 'item_price_state_refresh', array['uuid'], 'void', 'refresh returns void');
-- The lock comes before the computation (the two-session proof is #110).
select ok(
  position('for update' in (select prosrc from pg_proc where proname = 'item_price_state_refresh'))
    < position('inventory_batches' in (select prosrc from pg_proc where proname = 'item_price_state_refresh'))
  and position('on conflict' in (select prosrc from pg_proc where proname = 'item_price_state_refresh'))
    < position('for update' in (select prosrc from pg_proc where proname = 'item_price_state_refresh')),
  'refresh inserts the row, locks it with for update, and only then reads the batches');

-- Triggers
select is((select string_agg(tgname::text || ':' || tgenabled::text, ',' order by tgname) from pg_trigger
  where tgname like 'item_price_state\_%' and not tgisinternal),
  'item_price_state_batches_delete:A,item_price_state_batches_insert:A,item_price_state_batches_update:A,item_price_state_items_insert:A,item_price_state_items_update:A',
  'five triggers, all enable always');
select is((select string_agg(pg_get_triggerdef(oid), ' | ' order by tgname) from pg_trigger
  where tgrelid = 'public.inventory_batches'::regclass and tgname like 'item_price_state\_%')
  ~ 'AFTER DELETE ON public.inventory_batches FOR EACH ROW.*AFTER INSERT ON public.inventory_batches FOR EACH ROW.*AFTER UPDATE OF item_id, selling_price, quantity_remaining, approved_at ON public.inventory_batches FOR EACH ROW',
  true, 'the batch triggers are row triggers after insert, update of the four columns, and delete');
select ok((select pg_get_triggerdef(oid) from pg_trigger where tgname = 'item_price_state_items_update')
  ~ 'AFTER UPDATE OF reorder_threshold ON public.items FOR EACH ROW',
  'the items update trigger watches reorder_threshold only');

-- ---------------------------------------------------------------------------------------
-- Events (B): after each, the table equals the view, the literal rule and the items
-- ---------------------------------------------------------------------------------------
select is(pg_temp.diff(), 'ok', 'baseline: the seeded database is consistent');

-- Item inserted by an Admin and by a Buyer (a role with no privilege on the table).
select pg_temp.who('a1');
set local role authenticated;
insert into public.items (id, name, unit, created_by)
  values (pg_temp.item(2), 'S128-002', 'tin', '00000000-0000-0000-0000-0000000000a1');
reset role;
select pg_temp.who('');
select is(pg_temp.ps(2), 'null/out', 'item inserted by an Admin: null price, out');
select is(pg_temp.diff(), 'ok', 'item inserted by an Admin: table equals the view');
select pg_temp.who('b1');
set local role authenticated;
insert into public.items (id, name, unit, created_by)
  values (pg_temp.item(3), 'S128-003', 'tin', '00000000-0000-0000-0000-0000000000b1');
reset role;
select pg_temp.who('');
select is(pg_temp.ps(3), 'null/out', 'item inserted by a Buyer: null price, out');
select is(pg_temp.diff(), 'ok', 'item inserted by a Buyer: table equals the view');

-- Reorder threshold: stock equal to the threshold is ok, one below is low; stock 0 stays out.
select pg_temp.mk(4, 10);
select pg_temp.bt(4, 1, 700, 10, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.ps(4), '700/ok', 'stock equal to the threshold is ok');
select pg_temp.who('a1');
set local role authenticated;
update public.items set reorder_threshold = 11 where id = pg_temp.item(4);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(4), '700/low', 'threshold raised above the stock: low');
select is(pg_temp.diff(), 'ok', 'threshold change: table equals the view');
update public.items set reorder_threshold = 10 where id = pg_temp.item(4);
select is(pg_temp.ps(4), '700/ok', 'threshold back: ok');
update public.items set reorder_threshold = 0 where id = pg_temp.item(2);
select is(pg_temp.ps(2), 'null/out', 'stock 0 with threshold 0 stays out');
select is(pg_temp.diff(), 'ok', 'threshold changes: table equals the view');

-- Deactivated and reactivated: the row stays, unchanged.
select pg_temp.mk(5, 3);
select pg_temp.bt(5, 1, 100, 5, '2026-01-01 00:00:00+00', 'active');
create temp table keep as select pg_temp.ctid_of(5) as c, pg_temp.upd_of(5) as u, pg_temp.ps(5) as p;
select pg_temp.who('a1');
set local role authenticated;
update public.items set active = false where id = pg_temp.item(5);
reset role;
select pg_temp.who('');
select is(pg_temp.ctid_of(5) || '|' || pg_temp.ps(5), (select c || '|' || p from keep), 'deactivated: the row stays and is unchanged');
select is(pg_temp.diff(), 'ok', 'deactivated: table equals the literal rule (the view hides the item)');
update public.items set active = true where id = pg_temp.item(5);
select is(pg_temp.ctid_of(5) || '|' || pg_temp.upd_of(5), (select c || '|' || u from keep), 'reactivated: still the same row, no write');
select is(pg_temp.diff(), 'ok', 'reactivated: table equals the view');

-- Batch inserted queued with approved_at null does not count; approved counts.
select pg_temp.mk(6);
select pg_temp.bt(6, 1, 300, 5, null, 'queued');
select is(pg_temp.ps(6), 'null/out', 'a batch with approved_at null does not count');
select pg_temp.bt(6, 2, 310, 5, '2026-01-02 00:00:00+00', 'queued');
select is(pg_temp.ps(6), '310/ok', 'an approved batch counts');
select is(pg_temp.diff(), 'ok', 'batches inserted: table equals the view');

-- approve_submission as an Admin: first batch active, second queued, price stays the first's.
select pg_temp.mk(7);
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at) values
  ('20000000-0000-0128-0000-000000000001', 'melchior', pg_temp.item(7), 4, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0128-0000-000000000002', 'melchior', pg_temp.item(7), 6, 120, null, null, '00000000-0000-0000-0000-0000000000b1', now());
select pg_temp.who('a1');
set local role authenticated;
select public.approve_submission('20000000-0000-0128-0000-000000000001', 900);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(7), '900/ok', 'approve_submission by an Admin: the first batch sets the price');
select is((select status::text from public.inventory_batches where source_submission_id = '20000000-0000-0128-0000-000000000001'),
  'active', 'the first approved batch is active');
select pg_temp.who('a1');
set local role authenticated;
select public.approve_submission('20000000-0000-0128-0000-000000000002', 950);
reset role;
select pg_temp.who('');
select is((select status::text from public.inventory_batches where source_submission_id = '20000000-0000-0128-0000-000000000002'),
  'queued', 'the second approved batch is queued');
select is(pg_temp.ps(7), '900/ok', 'the price stays the first batch''s');
select is(pg_temp.diff(), 'ok', 'approvals: table equals the view');

-- Two batches with the same approved_at: the smaller id wins, repeatably.
select pg_temp.mk(8);
select pg_temp.bt(8, 2, 222, 5, '2026-01-01 00:00:00+00', 'queued');
select pg_temp.bt(8, 1, 111, 5, '2026-01-01 00:00:00+00', 'queued');
select is(pg_temp.ps(8), '111/ok', 'same approved_at: the batch with the smaller id sets the price');
select public.item_price_state_refresh(pg_temp.item(8));
select is(pg_temp.ps(8), '111/ok', 'a recompute gives the same answer');
select is(pg_temp.diff(), 'ok', 'same approved_at: table equals the view');

-- selling_price edited by postgres: the price follows, including to 0.
select pg_temp.mk(9);
select pg_temp.bt(9, 1, 400, 5, '2026-01-01 00:00:00+00', 'active');
update public.inventory_batches set selling_price = 450 where id = pg_temp.bid(9, 1);
select is(pg_temp.ps(9), '450/ok', 'edited selling_price: the price follows');
update public.inventory_batches set selling_price = 0 where id = pg_temp.bid(9, 1);
select is(pg_temp.ps(9), '0/ok', 'selling_price 0 stays 0');
select is(pg_temp.diff(), 'ok', 'price edits: table equals the view');

-- quantity_remaining reaches 0 and the batch becomes depleted.
select pg_temp.mk(10);
select pg_temp.bt(10, 1, 100, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(10, 2, 200, 5, '2026-01-02 00:00:00+00', 'queued');
update public.inventory_batches set quantity_remaining = 0, status = 'depleted' where id = pg_temp.bid(10, 1);
select is(pg_temp.ps(10), '200/ok', 'depleted batch: the price moves to the next batch');
update public.inventory_batches set quantity_remaining = 0, status = 'depleted' where id = pg_temp.bid(10, 2);
select is(pg_temp.ps(10), 'null/out', 'no batch left: null price, out');
select is(pg_temp.diff(), 'ok', 'depletion: table equals the view');

-- Cashier sale lines (real #12 trigger, as the Cashier role).
select pg_temp.mk(11, 2);
select pg_temp.bt(11, 1, 500, 3, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(11, 2, 550, 3, '2026-01-02 00:00:00+00', 'queued');
select pg_temp.who('c1');
set local role authenticated;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line(1), 'a0000000-0000-0000-0000-000000000001', pg_temp.item(11), 5, 500);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(11), '550/low', 'a Cashier sale spanning two batches: next batch price, 1 left below threshold 2 is low');
select is(pg_temp.diff(), 'ok', 'two-batch sale: table equals the view');
select pg_temp.mk(12);
select pg_temp.bt(12, 1, 600, 2, '2026-01-01 00:00:00+00', 'active');
select pg_temp.who('c1');
set local role authenticated;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line(2), 'a0000000-0000-0000-0000-000000000001', pg_temp.item(12), 5, 600);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(12), 'null/out', 'an oversell leaves stock 0: null price, out');
select is((select quantity from public.sale_line_shortfalls where sale_line_id = pg_temp.line(2)), 3::numeric, 'the oversell wrote a shortfall row');
select is(pg_temp.diff(), 'ok', 'oversell: table equals the view');

-- Refund as the Cashier (real #14 trigger): stock returns to a depleted batch.
select pg_temp.mk(13);
select pg_temp.bt(13, 1, 800, 2, '2026-01-01 00:00:00+00', 'active');
select pg_temp.who('c1');
set local role authenticated;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line(3), 'a0000000-0000-0000-0000-000000000001', pg_temp.item(13), 2, 800);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(13), 'null/out', 'sold out: null price, out');
select pg_temp.who('c1');
set local role authenticated;
insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values ('e0000000-0000-0128-0000-000000000001', pg_temp.line(3), 1, 'damaged', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 11:00:00+00');
reset role;
select pg_temp.who('');
select is(pg_temp.ps(13), '800/ok', 'a refund to a depleted batch: its price returns, state leaves out');
select is(pg_temp.diff(), 'ok', 'refund: table equals the view');
-- A refund returning stock to two batches of one line.
select pg_temp.mk(14, 4);
select pg_temp.bt(14, 1, 100, 2, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(14, 2, 200, 2, '2026-01-02 00:00:00+00', 'queued');
select pg_temp.who('c1');
set local role authenticated;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (pg_temp.line(4), 'a0000000-0000-0000-0000-000000000001', pg_temp.item(14), 4, 100);
reset role;
select pg_temp.who('');
select is(pg_temp.ps(14), 'null/out', 'four sold from two batches: out');
select pg_temp.who('c1');
set local role authenticated;
insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values ('e0000000-0000-0128-0000-000000000002', pg_temp.line(4), 3, 'damaged', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 11:00:00+00');
reset role;
select pg_temp.who('');
select is(pg_temp.ps(14), '100/low', 'a refund to two batches: the oldest batch with stock sets the price; 3 below threshold 4 is low');
select is(pg_temp.diff(), 'ok', 'two-batch refund: table equals the view');

-- A batch moved to another item: both rows are recomputed.
select pg_temp.mk(15);
select pg_temp.mk(16);
select pg_temp.bt(15, 1, 10, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(16, 1, 20, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(15, 2, 11, 5, '2026-01-02 00:00:00+00', 'queued');
update public.inventory_batches set item_id = pg_temp.item(16), status = 'queued', approved_at = '2026-01-03 00:00:00+00' where id = pg_temp.bid(15, 1);
select is(pg_temp.ps(15) || ' ' || pg_temp.ps(16), '11/ok 20/ok', 'a batch moved to another item: the old and the new item are both recomputed');
select is(pg_temp.diff(), 'ok', 'moved batch: table equals the view');
-- Moving the batch to an item that did not exist before it is not possible; move back to check the other direction.
update public.inventory_batches set item_id = pg_temp.item(15) where id = pg_temp.bid(15, 1);
select is(pg_temp.ps(15) || ' ' || pg_temp.ps(16), '11/ok 20/ok', 'moved back: both rows right');

-- A batch deleted by postgres.
select pg_temp.mk(17);
select pg_temp.bt(17, 1, 5, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(17, 2, 6, 5, '2026-01-02 00:00:00+00', 'queued');
delete from public.inventory_batches where id = pg_temp.bid(17, 1);
select is(pg_temp.ps(17), '6/ok', 'a deleted batch: the item''s row is recomputed');
delete from public.inventory_batches where id = pg_temp.bid(17, 2);
select is(pg_temp.ps(17), 'null/out', 'the last batch deleted: null price, out');
select is(pg_temp.diff(), 'ok', 'deletes: table equals the view');

-- One statement that changes batches of two items.
select pg_temp.mk(18);
select pg_temp.mk(19);
select pg_temp.bt(18, 1, 10, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(19, 1, 20, 5, '2026-01-01 00:00:00+00', 'active');
update public.inventory_batches set selling_price = selling_price + 1 where item_id in (pg_temp.item(18), pg_temp.item(19));
select is(pg_temp.ps(18) || ' ' || pg_temp.ps(19), '11/ok 21/ok', 'one statement over two items: both rows right');
select is(pg_temp.diff(), 'ok', 'multi-item update: table equals the view');

-- ---------------------------------------------------------------------------------------
-- No-op writes
-- ---------------------------------------------------------------------------------------
select pg_temp.mk(20);
select pg_temp.bt(20, 1, 50, 10, '2026-01-01 00:00:00+00', 'active');
update public.item_price_state set updated_at = '2000-01-01' where item_id = pg_temp.item(20);
create temp table noop as select pg_temp.ctid_of(20) as c;
update public.inventory_batches set status = 'queued' where id = pg_temp.bid(20, 1);
select is(pg_temp.ctid_of(20) || '|' || pg_temp.upd_of(20)::date, (select c from noop) || '|2000-01-01', 'a status-only update leaves the row untouched');
update public.inventory_batches set cost_price = 60 where id = pg_temp.bid(20, 1);
select is(pg_temp.ctid_of(20) || '|' || pg_temp.upd_of(20)::date, (select c from noop) || '|2000-01-01', 'a cost_price-only update leaves the row untouched');
update public.inventory_batches set quantity_purchased = 200 where id = pg_temp.bid(20, 1);
select is(pg_temp.ctid_of(20) || '|' || pg_temp.upd_of(20)::date, (select c from noop) || '|2000-01-01', 'a quantity_purchased-only update leaves the row untouched');
update public.inventory_batches set selling_price = 50 where id = pg_temp.bid(20, 1);
select is(pg_temp.ctid_of(20) || '|' || pg_temp.upd_of(20)::date, (select c from noop) || '|2000-01-01', 'a trigger-column update to the same value writes nothing');
select public.item_price_state_refresh(pg_temp.item(20));
select is(pg_temp.ctid_of(20) || '|' || pg_temp.upd_of(20)::date, (select c from noop) || '|2000-01-01', 'an unchanged recompute never writes');
update public.inventory_batches set selling_price = 55 where id = pg_temp.bid(20, 1);
select is(pg_temp.upd_of(20), now(), 'after a real change updated_at = now()');
select is(pg_temp.ps(20), '55/ok', 'and the price changed');

-- ---------------------------------------------------------------------------------------
-- Back-fill, idempotence, repair path, rollback
-- ---------------------------------------------------------------------------------------
create temp table before_all as
  select s.item_id, s.ctid::text as c, s.updated_at, s.current_price, s.stock_state from public.item_price_state s;
select public.item_price_state_refresh(i.id) from public.items i;
select is_empty($$ select 1 from before_all b full join public.item_price_state s on s.item_id = b.item_id
  where b.c is distinct from s.ctid::text or b.updated_at is distinct from s.updated_at $$,
  'refreshing every item again leaves every row unchanged (same ctid, same updated_at)');
delete from public.item_price_state;
select is((select count(*)::int from public.item_price_state), 0, 'the table can be emptied by postgres');
select public.item_price_state_refresh(id) from public.items;
select is_empty($$ select 1 from before_all b full join public.item_price_state s on s.item_id = b.item_id
  where b.current_price is distinct from s.current_price or b.stock_state is distinct from s.stock_state
    or b.item_id is null or s.item_id is null $$,
  'one refresh over all items restores the exact rows (the repair path)');
select is(pg_temp.diff(), 'ok', 'after the repair the table equals the view');

-- A rolled-back transaction leaves the table unchanged.
select pg_temp.mk(21);
select pg_temp.bt(21, 1, 70, 5, '2026-01-01 00:00:00+00', 'active');
create temp table rb as select md5(string_agg(s::text, '|' order by s.item_id)) as h from public.item_price_state s;
do $$
begin
  update public.inventory_batches set selling_price = 71 where id = pg_temp.bid(21, 1);
  insert into public.items (id, name, unit) values (pg_temp.item(22), 'S128-022', 'tin');
  raise exception 'rollback' using errcode = 'ZZ001';
exception when sqlstate 'ZZ001' then null;
end $$;
select is((select md5(string_agg(s::text, '|' order by s.item_id)) from public.item_price_state s), (select h from rb),
  'a rolled-back change leaves the table unchanged');
select is(pg_temp.ps(21), '70/ok', 'the price is still the committed one');

-- Triggers also fire when replication is replica (enable always).
set local session_replication_role = replica;
update public.inventory_batches set selling_price = 72 where id = pg_temp.bid(21, 1);
reset session_replication_role;
select is(pg_temp.ps(21), '72/ok', 'the triggers fire under session_replication_role = replica');

-- Seed removal in the security matrix: deleting batches then items leaves no row behind.
select pg_temp.mk(23);
select pg_temp.bt(23, 1, 70, 5, '2026-01-01 00:00:00+00', 'active');
delete from public.inventory_batches where item_id = pg_temp.item(23);
delete from public.items where id = pg_temp.item(23);
select is(pg_temp.ps(23), 'none', 'deleting an item removes its row (cascade)');
select is(pg_temp.diff(), 'ok', 'end: table equals the view and the literal rule');

select * from finish();
rollback;
