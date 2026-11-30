begin;
select plan(167);

-- Price and stock views (issue #17): item_prices, admin_low_stock, admin_shopping_list.
-- Fixtures as the postgres superuser, readers run as the signed-in roles.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'inactive-cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com'),
  ('00000000-0000-0000-0000-0000000000e1', 'noprofile@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier', active = false where id = '00000000-0000-0000-0000-0000000000c3';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000e1';

-- Helpers (temporary, postgres only). Item n is named 'T' || n (zero padded).
create function pg_temp.item(n int) returns uuid language sql as $$ select ('10000000-0000-0000-0002-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(n int, k int) returns uuid language sql as $$ select ('30000000-0000-0000-' || lpad(n::text, 4, '0') || '-' || lpad(k::text, 12, '0'))::uuid $$;
-- Item n with a reorder threshold and a target (default high, so it is on the shopping list).
create function pg_temp.mk(n int, thr numeric, tgt numeric default 1000, act boolean default true) returns void language sql as $$
  insert into public.items (id, name, unit, reorder_threshold, target_stock, active)
  values (pg_temp.item(n), 'T' || lpad(n::text, 3, '0'), 'tin', thr, tgt, act) $$;
-- Batch k of item n: selling price, remaining, approved_at (null = not approved), status.
create function pg_temp.bt(n int, k int, price numeric, rem numeric, appr text, st text) returns void language sql as $$
  insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
  values (pg_temp.bid(n, k), pg_temp.item(n), 50, price, 100, rem, st::public.batch_status, appr::timestamptz) $$;
create function pg_temp.claims(w text) returns text language sql as $$
  select case w
    when 'anon' then '{"role":"anon"}'
    when 'nosub' then '{"role":"authenticated"}'
    else '{"sub":"00000000-0000-0000-0000-0000000000' || w || '","role":"authenticated"}' end $$;
create function pg_temp.dbrole(w text) returns text language sql as $$ select case w when 'anon' then 'anon' else 'authenticated' end $$;
-- Runs a query that returns one text column as who; returns the rows joined with ',' ('none'
-- when empty) or 'ERR:<sqlstate>:<message>'.
-- who: a1 Admin, a2 inactive Admin, b1 Buyer, c1 Cashier, c3 inactive Cashier, d1 no role,
-- e1 no profile, nosub, anon.
create function pg_temp.q(w text, stmt text) returns text language plpgsql as $f$
declare res text;
begin
  perform set_config('request.jwt.claims', pg_temp.claims(w), true);
  execute format('set local role %I', pg_temp.dbrole(w));
  begin
    execute 'select coalesce(string_agg(x, '','' ), ''none'') from (' || stmt || ') t(x)' into res;
  exception when others then
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;
-- Runs a data-changing statement as who: 'ok:<rows>' or 'ERR:...'. Only used for statements
-- that are expected to fail, so nothing needs rolling back.
create function pg_temp.d(w text, stmt text) returns text language plpgsql as $f$
declare res text; n bigint;
begin
  perform set_config('request.jwt.claims', pg_temp.claims(w), true);
  execute format('set local role %I', pg_temp.dbrole(w));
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
-- Item n as the Admin sees it: 'price/state', the low-stock row, the shopping row, the stock.
create function pg_temp.pr(n int, w text default 'a1') returns text language sql as $$
  select pg_temp.q(w, format('select coalesce(current_price::text, ''null'') || ''/'' || stock_state from public.item_prices where id = %L', pg_temp.item(n))) $$;
create function pg_temp.low(n int) returns text language sql as $$
  select pg_temp.q('a1', format('select total_stock::text || ''/'' || reorder_threshold::text from public.admin_low_stock where id = %L', pg_temp.item(n))) $$;
create function pg_temp.shop(n int) returns text language sql as $$
  select pg_temp.q('a1', format('select total_stock::text || ''/'' || target_stock::text || ''/'' || quantity_needed::text from public.admin_shopping_list where id = %L', pg_temp.item(n))) $$;
create function pg_temp.stock(n int) returns text language sql as $$
  select pg_temp.q('a1', format('select total_stock::text from public.admin_shopping_list where id = %L', pg_temp.item(n))) $$;

-- ---------------------------------------------------------------------------------------
-- Shape: columns, types, options, grants.
-- ---------------------------------------------------------------------------------------
select is((select string_agg(column_name || ' ' || data_type, ', ' order by ordinal_position) from information_schema.columns
  where table_schema = 'public' and table_name = 'item_prices'),
  'id uuid, name text, barcode text, unit text, current_price numeric, stock_state text', 'item_prices has exactly its six columns');
select is((select string_agg(column_name || ' ' || data_type, ', ' order by ordinal_position) from information_schema.columns
  where table_schema = 'public' and table_name = 'admin_low_stock'),
  'id uuid, name text, unit text, total_stock numeric, reorder_threshold numeric', 'admin_low_stock has exactly its five columns');
select is((select string_agg(column_name || ' ' || data_type, ', ' order by ordinal_position) from information_schema.columns
  where table_schema = 'public' and table_name = 'admin_shopping_list'),
  'id uuid, name text, unit text, total_stock numeric, target_stock numeric, quantity_needed numeric', 'admin_shopping_list has exactly its six columns');
select is_empty($$ select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'item_prices'
    and column_name ~ 'cost|quantity|stock$|batch|threshold|target|margin|profit' $$,
  'item_prices has no cost, quantity, stock, batch, threshold, target, margin or profit column');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v' and c.relname in ('item_prices', 'admin_low_stock', 'admin_shopping_list')
    and c.reloptions @> array['security_barrier=true'] and not (c.reloptions @> array['security_invoker=true'])), 3::bigint,
  'all three views are security_barrier and not security_invoker (owner rights)');
select is((select string_agg(c.relname || ':' || (select string_agg(a.privilege_type || '>' || coalesce(r.rolname, 'public'), ',' order by a.privilege_type)
    from aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee where a.grantee <> c.relowner and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))), ';' order by c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('item_prices', 'admin_low_stock', 'admin_shopping_list')),
  'admin_low_stock:SELECT>authenticated;admin_shopping_list:SELECT>authenticated;item_prices:SELECT>authenticated',
  'each view grants select to authenticated only, nothing to anon or public');

-- ---------------------------------------------------------------------------------------
-- Price and stock rules.
-- ---------------------------------------------------------------------------------------
-- Two batches: A (earlier, 150, remaining 3) and B (later, 200, remaining 10).
select pg_temp.mk(1, 0);
select pg_temp.bt(1, 1, 150, 3, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(1, 2, 200, 10, '2026-01-02 00:00:00+00', 'queued');
select is(pg_temp.pr(1), '150/ok', 'two batches: current_price is the older batch (150)');
select is(pg_temp.stock(1), '13', 'two batches: total_stock is 13');
update public.inventory_batches set quantity_remaining = 0, status = 'depleted' where id = pg_temp.bid(1, 1);
select is(pg_temp.pr(1), '200/ok', 'after A is consumed: current_price is 200');
select is(pg_temp.stock(1), '10', 'after A is consumed: total_stock is 10');

-- Same, but A is consumed through a real sale line (the #12 trigger does it).
select pg_temp.mk(2, 0);
select pg_temp.bt(2, 1, 150, 3, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(2, 2, 200, 10, '2026-01-02 00:00:00+00', 'queued');
-- A sale needs a real shift of the same cashier (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000001', '2026-11-14 10:00:00+00', 'cash');
select is(pg_temp.pr(2) || '|' || pg_temp.stock(2), '150/ok|13', 'real sale: before the sale 150 and 13');
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', pg_temp.item(2), 3, 150);
select is((select status::text from public.inventory_batches where id = pg_temp.bid(2, 1)), 'depleted', 'real sale: the trigger depleted batch A');
select is(pg_temp.pr(2) || '|' || pg_temp.stock(2), '200/ok|10', 'real sale: after the sale current_price 200 and total_stock 10');

-- A sale that spans two batches (FIFO case): 5 of 13, the price moves to batch B's.
select pg_temp.mk(3, 0);
select pg_temp.bt(3, 1, 150, 3, '2026-01-01 00:00:00+00', 'active');
select pg_temp.bt(3, 2, 200, 10, '2026-01-02 00:00:00+00', 'queued');
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values ('b0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', pg_temp.item(3), 5, 150);
select is(pg_temp.pr(3) || '|' || pg_temp.stock(3), '200/ok|8', 'a sale spanning two batches: price 200, stock 8');

-- Same approved_at: the smaller id wins, repeatably.
select pg_temp.mk(4, 0);
select pg_temp.bt(4, 2, 222, 5, '2026-01-01 00:00:00+00', 'queued');
select pg_temp.bt(4, 1, 111, 5, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.pr(4), '111/ok', 'same approved_at: the smaller id wins');
select is(pg_temp.pr(4), '111/ok', 'same approved_at: same answer on a second run');

-- Queued with approved_at set and no active batch: still sets the price and counts.
select pg_temp.mk(5, 0);
select pg_temp.bt(5, 1, 175, 4, '2026-01-01 00:00:00+00', 'queued');
select is(pg_temp.pr(5) || '|' || pg_temp.stock(5), '175/ok|4', 'queued with approved_at and no active batch: price 175, stock 4');
-- Queued with approved_at null: never counts.
select pg_temp.mk(6, 0);
select pg_temp.bt(6, 1, 175, 4, null, 'queued');
select is(pg_temp.pr(6) || '|' || pg_temp.stock(6), 'null/out|0', 'queued with approved_at null: price null, stock 0, out');
-- ... and does not mask an approved batch of the same item.
select pg_temp.mk(7, 0);
select pg_temp.bt(7, 1, 100, 4, null, 'queued');
select pg_temp.bt(7, 2, 300, 6, '2026-02-01 00:00:00+00', 'queued');
select is(pg_temp.pr(7) || '|' || pg_temp.stock(7), '300/ok|6', 'an unapproved batch is ignored beside an approved one');

-- No batches.
select pg_temp.mk(8, 3);
select is(pg_temp.pr(8), 'null/out', 'no batches: row present, price null, out');
select is(pg_temp.low(8), '0/3', 'no batches, threshold 3: in admin_low_stock with stock 0');
select pg_temp.mk(9, 0);
select is(pg_temp.pr(9), 'null/out', 'no batches, threshold 0: still present and out');
select is(pg_temp.low(9), 'none', 'no batches, threshold 0: not in admin_low_stock');

-- All depleted: never the old price.
select pg_temp.mk(10, 0);
select pg_temp.bt(10, 1, 150, 0, '2026-01-01 00:00:00+00', 'depleted');
select is(pg_temp.pr(10), 'null/out', 'all batches depleted: price null (not the old price), out');
select is(pg_temp.stock(10), '0', 'all batches depleted: total_stock 0');

-- A selling price of 0 is 0, not null.
select pg_temp.mk(11, 0);
select pg_temp.bt(11, 1, 0, 2, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.pr(11), '0/ok', 'selling price 0 is returned as 0');

-- Threshold 5: stock 6, 5, 4, 0.
select pg_temp.mk(12, 5); select pg_temp.bt(12, 1, 100, 6, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(13, 5); select pg_temp.bt(13, 1, 100, 5, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(14, 5); select pg_temp.bt(14, 1, 100, 4, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(15, 5);
select is(pg_temp.pr(12) || '|' || pg_temp.low(12), '100/ok|none', 'threshold 5, stock 6: ok, not listed');
select is(pg_temp.pr(13) || '|' || pg_temp.low(13), '100/ok|none', 'threshold 5, stock 5: ok, not listed');
select is(pg_temp.pr(14) || '|' || pg_temp.low(14), '100/low|4/5', 'threshold 5, stock 4: low, listed');
select is(pg_temp.pr(15) || '|' || pg_temp.low(15), 'null/out|0/5', 'threshold 5, stock 0: out, listed');
-- Threshold 0: stock 0 is out and not listed; stock 1 is ok.
select pg_temp.mk(16, 0); select pg_temp.bt(16, 1, 100, 1, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.pr(16) || '|' || pg_temp.low(16), '100/ok|none', 'threshold 0, stock 1: ok, not listed');
select is(pg_temp.pr(9) || '|' || pg_temp.low(9), 'null/out|none', 'threshold 0, stock 0: out, not listed');

-- Shopping list.
select pg_temp.mk(20, 0, 10); select pg_temp.bt(20, 1, 100, 4, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(21, 0, 10); select pg_temp.bt(21, 1, 100, 10, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(22, 0, 10); select pg_temp.bt(22, 1, 100, 12, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(23, 0, 0);  select pg_temp.bt(23, 1, 100, 3, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(24, 0, 10);
select pg_temp.mk(25, 0, 0);
select pg_temp.mk(26, 5, 10); select pg_temp.bt(26, 1, 100, 7, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.shop(20), '4/10/6', 'target 10, stock 4: needs 6');
select is(pg_temp.shop(21), 'none', 'target 10, stock 10: absent');
select is(pg_temp.shop(22), 'none', 'target 10, stock 12: absent');
select is(pg_temp.shop(23), 'none', 'target 0, stock 3: absent');
select is(pg_temp.shop(25), 'none', 'target 0, stock 0: absent');
select is(pg_temp.shop(24), '0/10/10', 'target 10, stock 0: needs 10');
select is(pg_temp.shop(26) || '|' || pg_temp.low(26), '7/10/3|none', 'stock 7, threshold 5, target 10: on the shopping list, not on the low-stock list');
-- Queued approved batches count in the shopping math.
select pg_temp.mk(27, 0, 10); select pg_temp.bt(27, 1, 100, 4, '2026-01-01 00:00:00+00', 'queued');
select is(pg_temp.shop(27), '4/10/6', 'a queued batch with approved_at counts toward the shopping list math');
-- Pending submissions do not count (#120).
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, buyer_id, captured_at)
values ('20000000-0000-0000-0000-000000000001', 'melchior', pg_temp.item(27), 50, 100, 5000, '00000000-0000-0000-0000-0000000000b1', now());
select is(pg_temp.shop(27), '4/10/6', 'a pending purchase submission does not count toward the shopping list');

-- Inactive items: in none of the views; their batches change no other row; reactivating.
select pg_temp.mk(30, 5, 10, false); select pg_temp.bt(30, 1, 100, 50, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(31, 5, 10, false);
select pg_temp.mk(32, 5, 10, false); select pg_temp.bt(32, 1, 100, 2, '2026-01-01 00:00:00+00', 'active');
select pg_temp.mk(33, 0, 10, false); select pg_temp.bt(33, 1, 100, 8, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.pr(30) || pg_temp.pr(31) || pg_temp.pr(32) || pg_temp.pr(33), 'nonenonenonenone', 'inactive items are not in item_prices');
select is(pg_temp.low(30) || pg_temp.low(31) || pg_temp.low(32) || pg_temp.low(33), 'nonenonenonenone', 'inactive items are not in admin_low_stock');
select is(pg_temp.shop(30) || pg_temp.shop(31) || pg_temp.shop(32) || pg_temp.shop(33), 'nonenonenonenone', 'inactive items are not in admin_shopping_list');
select is(pg_temp.pr(20) || '|' || pg_temp.shop(20), '100/ok|4/10/6', 'inactive items'' batches do not change another item''s row');
update public.items set active = true where id = pg_temp.item(32);
select is(pg_temp.pr(32) || '|' || pg_temp.low(32) || '|' || pg_temp.shop(32), '100/low|2/5|2/10/8', 'reactivating an item makes it appear in all three views at once');

-- Order: by name, then id.
select is(pg_temp.q('a1', $$ select name from public.item_prices where name in ('T020', 'T012', 'T016') $$), 'T012,T016,T020',
  'item_prices is ordered by name');

-- ---------------------------------------------------------------------------------------
-- Access. Item 40 is low on stock and below target, so it is in every view.
-- ---------------------------------------------------------------------------------------
select pg_temp.mk(40, 5, 10); select pg_temp.bt(40, 1, 120, 1, '2026-01-01 00:00:00+00', 'active');
select is(pg_temp.q(w, format('select name from public.item_prices where id = %L', pg_temp.item(40))), 'T040', format('%s reads item_prices', w))
from unnest(array['a1', 'b1', 'c1']) w;
select is(pg_temp.q('c1', format('select current_price::text || stock_state from public.item_prices where id = %L', pg_temp.item(40))), '120low',
  'the Cashier sees the real price and state although batches are closed to them');
select is(pg_temp.q(w, 'select count(*)::text from public.item_prices'), pg_temp.q('a1', 'select count(*)::text from public.item_prices'),
  format('%s reads the same number of item_prices rows as the Admin', w))
from unnest(array['b1', 'c1']) w;
select is(pg_temp.q(w, 'select name from public.item_prices'), 'none', format('%s reads 0 rows of item_prices', w))
from unnest(array['a2', 'c3', 'd1', 'e1', 'nosub']) w;
select is(pg_temp.q('anon', 'select name from public.item_prices'), 'ERR:42501:permission denied for view item_prices', 'anon cannot read item_prices');

select is(pg_temp.low(40), '1/5', 'Admin reads the item in admin_low_stock');
select is(pg_temp.shop(40), '1/10/9', 'Admin reads the item in admin_shopping_list');
select isnt(pg_temp.q('a1', 'select count(*)::text from public.admin_low_stock'), '0', 'Admin sees a non-empty admin_low_stock');
select isnt(pg_temp.q('a1', 'select count(*)::text from public.admin_shopping_list'), '0', 'Admin sees a non-empty admin_shopping_list');
select is(pg_temp.q(w, 'select name from public.admin_low_stock'), 'none', format('%s reads 0 rows of admin_low_stock', w))
from unnest(array['b1', 'c1', 'a2', 'c3', 'd1', 'e1', 'nosub']) w;
select is(pg_temp.q(w, 'select name from public.admin_shopping_list'), 'none', format('%s reads 0 rows of admin_shopping_list', w))
from unnest(array['b1', 'c1', 'a2', 'c3', 'd1', 'e1', 'nosub']) w;
select is(pg_temp.q('anon', 'select name from public.admin_low_stock'), 'ERR:42501:permission denied for view admin_low_stock', 'anon cannot read admin_low_stock');
select is(pg_temp.q('anon', 'select name from public.admin_shopping_list'), 'ERR:42501:permission denied for view admin_shopping_list', 'anon cannot read admin_shopping_list');

-- insert, update and delete fail 42501 for every principal.
select is(pg_temp.d(w, format('%s public.%s %s', op, v,
    case op when 'insert into' then '(id) values (gen_random_uuid())' when 'update' then 'set name = ''x''' else '' end)),
  format('ERR:42501:permission denied for view %s', v), format('%s %s as %s fails 42501', op, v, w))
from unnest(array['item_prices', 'admin_low_stock', 'admin_shopping_list']) v,
  unnest(array['insert into', 'update', 'delete from']) op,
  unnest(array['a1', 'b1', 'c1', 'a2', 'c3', 'd1', 'e1', 'nosub', 'anon']) w;

-- Deactivating a signed-in Cashier hides the rows at once; reactivating brings them back.
select is(pg_temp.q('c1', format('select name from public.item_prices where id = %L', pg_temp.item(40))), 'T040', 'Cashier reads item 40 before deactivation');
update public.profiles set active = false where id = '00000000-0000-0000-0000-0000000000c1';
select is(pg_temp.q('c1', 'select name from public.item_prices'), 'none', 'a deactivated Cashier reads 0 rows of item_prices on the next select');
update public.profiles set active = true where id = '00000000-0000-0000-0000-0000000000c1';
select is(pg_temp.q('c1', format('select name from public.item_prices where id = %L', pg_temp.item(40))), 'T040', 'a reactivated Cashier reads the rows again');

-- Costs stay hidden.
select is(pg_temp.q(w, 'select cost_price::text from public.item_prices'), 'ERR:42703:column "cost_price" does not exist', format('%s: select cost_price from item_prices is 42703', w))
from unnest(array['c1', 'b1']) w;
select is(pg_temp.q(w, 'select cost_price::text from public.inventory_batches'), 'none', format('%s still reads 0 rows of inventory_batches', w))
from unnest(array['c1', 'b1']) w;

select * from finish();
rollback;
