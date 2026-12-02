begin;

-- The dev seed (#21) is in the database; remove it inside this transaction (rolled back at the
-- end) so the hard-coded counts below hold.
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
select plan(2906);

-- Security matrix (issue #16). The matrix of who may do what is written out below as literal
-- data. It is not computed from the catalogs it is checked against. Legend of the expected
-- outcome of a statement:
--   all / own / 0 rows  the statement runs; a select returns every row, the caller's rows, or
--                       none (a grant exists but no policy matches). Asserted by row count.
--   RLS                 42501 "new row violates row-level security policy for table"
--   P                   42501 "permission denied for table|view|function" (no grant)
--   23000               append-only or immutability trigger (only the owner and service_role
--                       get that far)
-- Every statement runs in its own savepoint that is rolled back, so cells do not affect
-- each other. Signed-in principals run with `set local role authenticated` plus
-- request.jwt.claims, so the grants are tested for real.

-- ---------------------------------------------------------------------------------------
-- Fixtures (postgres). Users: a1 Admin, a2 inactive Admin, b1 Buyer A, b2 Buyer B, c1 Cashier A,
-- c2 Cashier B, c3 inactive Cashier, c4 Cashier with an open shift, d1 no role, e1 no profile.
-- Owners (a1 a2 b1 b2 c1 c2 c3 d1) each own one submission, shift, sale, line and refund,
-- so every non-null value is there and "0 rows" proves hiding, not an empty table.
-- ---------------------------------------------------------------------------------------
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000' || c)::uuid, c || '@example.com'
from unnest(array['a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'c3', 'c4', 'd1', 'e1']) c;
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[12]$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b[12]$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c[1-4]$';
update public.profiles set active = false where id::text ~ '-0000000000(a2|c3)$';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000e1';

insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active) values
  ('10000000-0000-0000-0000-000000000001', 'Tomato paste', 'BC-1', '400g tin', 5, 10, true),
  ('10000000-0000-0000-0000-000000000002', 'Old item', 'BC-2', '1 pc', 0, 0, false),
  ('10000000-0000-0000-0000-000000000003', 'Sardines', 'BC-3', '125g tin', 10, 20, true);
insert into public.inventory_batches
  (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 100, 150, 1000, 1000, 'active', now() - interval '1 day'),
  ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 100, 150, 5, 5, 'active', now() - interval '1 day');

create temp table owners (code text primary key);
insert into owners values ('a1'), ('a2'), ('b1'), ('b2'), ('c1'), ('c2'), ('c3'), ('d1');

insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, buyer_id, captured_at)
select ('20000000-0000-0000-0000-0000000000' || code)::uuid, 'melchior'::public.purchase_mode,
  '10000000-0000-0000-0000-000000000001', 10, 100, 1000,
  ('00000000-0000-0000-0000-0000000000' || code)::uuid, now()
from owners;

insert into public.shifts (id, cashier_id, opened_at, opening_float)
select ('51000000-0000-0000-0000-0000000000' || code)::uuid,
  ('00000000-0000-0000-0000-0000000000' || code)::uuid, '2026-11-14 08:00:00+00'::timestamptz, 1000::numeric
from owners
union all
select '51000000-0000-0000-0000-0000000000c4'::uuid, '00000000-0000-0000-0000-0000000000c4'::uuid,
  '2026-11-14 08:00:00+00'::timestamptz, 1000;
-- Owners' shifts are closed (c4's stays open). c1 has a variance and an open flag.
update public.shifts set closed_at = '2026-11-14 18:00:00+00', counted_cash = 1000,
  expected_cash = 1000, cash_variance = 0, card_total = 0, mobile_money_total = 0
where id::text ~ '-0000000000(a1|a2|b1|b2|c2|c3|d1)$';
update public.shifts set closed_at = '2026-11-14 18:00:00+00', counted_cash = 800,
  expected_cash = 1000, cash_variance = -200, card_total = 0, mobile_money_total = 0
where id = '51000000-0000-0000-0000-0000000000c1';
insert into public.flags (type, reference_type, reference_id, details) values
  ('cash_variance', 'shift', '51000000-0000-0000-0000-0000000000c1',
   '{"counted_cash": 800, "expected_cash": 1000, "cash_variance": -200}');
-- A flag with a known id, for resolve_flag (the others get random ids).
insert into public.flags (id, type, reference_type, reference_id, details) values
  ('f1a90000-0000-0000-0000-000000000001', 'photo_suspect', 'submission',
   '20000000-0000-0000-0000-0000000000b1', '{"reason": "blurry"}');

insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
select ('a1000000-0000-0000-0000-0000000000' || code)::uuid,
  ('00000000-0000-0000-0000-0000000000' || code)::uuid,
  ('51000000-0000-0000-0000-0000000000' || code)::uuid, '2026-11-14 09:00:00+00'::timestamptz, 'cash'::public.payment_method, 'ref-' || code
from owners;
-- Lines: item 1 quantity 2 at the batch price; c2 undercharges (price_variance flag);
-- d1 oversells item 3 (5 in stock, 10 sold: shortfall and oversell flag).
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
select ('b1000000-0000-0000-0000-0000000000' || code)::uuid,
  ('a1000000-0000-0000-0000-0000000000' || code)::uuid,
  case code when 'd1' then '10000000-0000-0000-0000-000000000003' else '10000000-0000-0000-0000-000000000001' end::uuid,
  case code when 'd1' then 10 else 2 end,
  case code when 'c2' then 100 else 150 end
from owners;
insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
select ('e1000000-0000-0000-0000-0000000000' || code)::uuid,
  ('b1000000-0000-0000-0000-0000000000' || code)::uuid, 1, 'wrong item', 'cash'::public.payment_method,
  ('00000000-0000-0000-0000-0000000000' || code)::uuid, '2026-11-14 10:00:00+00'::timestamptz
from owners;
-- One adjustment by the Admin a1 on a fixture batch, so "0 rows" proves hiding.
insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by)
values ('ad100000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', -1,
  'damaged', 'fixture', '00000000-0000-0000-0000-0000000000a1');

-- Device tokens (#61): one for the Admin a1 and one for the inactive Admin a2, so "own" is
-- one row and "0 rows" for everyone else proves hiding, not an empty table.
insert into public.device_tokens (user_id, token) values
  ('00000000-0000-0000-0000-0000000000a1', 'ExponentPushToken[matrixa1]'),
  ('00000000-0000-0000-0000-0000000000a2', 'ExponentPushToken[matrixa2]');

-- One audit entry by the Admin a1 (direct insert as postgres), so "0 rows" proves hiding.
insert into public.audit_log (id, actor_id, action, target_type, target_id, before, after)
values ('a0d17000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1',
  'flag_resolved', 'flag', 'f1a90000-0000-0000-0000-000000000001',
  '{"status":"open"}', '{"status":"resolved","resolution_note":"fixture"}');

-- ---------------------------------------------------------------------------------------
-- Principals. category picks the column of the matrix. u is the caller's own id as a SQL
-- literal (service_role and the owner use the Admin's, anonymous and "no sub" use null).
-- ---------------------------------------------------------------------------------------
create temp table principals (
  name text primary key, db_role text, sub text, ref text, category text, claims text, u text);
insert into principals (name, db_role, sub, ref, category) values
  ('admin', 'authenticated', 'a1', 'a1', 'admin'),
  ('inactive_admin', 'authenticated', 'a2', 'a2', 'none'),
  ('buyer_a', 'authenticated', 'b1', 'b1', 'buyer'),
  ('buyer_b', 'authenticated', 'b2', 'b2', 'buyer'),
  ('cashier_a', 'authenticated', 'c1', 'c1', 'cashier'),
  ('cashier_b', 'authenticated', 'c2', 'c2', 'cashier'),
  ('inactive_cashier', 'authenticated', 'c3', 'c3', 'none'),
  ('no_role', 'authenticated', 'd1', 'd1', 'none'),
  ('no_profile', 'authenticated', 'e1', 'e1', 'none'),
  ('no_sub', 'authenticated', null, 'ff', 'none'),
  ('anon', 'anon', null, 'ff', 'anon'),
  ('service_role', 'service_role', null, 'a1', 'svc'),
  ('owner', 'postgres', null, 'a1', 'svc'),
  ('cashier_c4', 'authenticated', 'c4', 'c4', 'c4');
update principals set
  claims = case
    when sub is not null then '{"sub":"00000000-0000-0000-0000-0000000000' || sub || '","role":"authenticated"}'
    when db_role = 'anon' then '{"role":"anon"}'
    when db_role = 'service_role' then '{"role":"service_role"}'
    when db_role = 'postgres' then ''
    else '{"role":"authenticated"}' end,
  u = case
    when sub is not null then '''00000000-0000-0000-0000-0000000000' || sub || '''::uuid'
    when category = 'svc' then '''00000000-0000-0000-0000-0000000000a1''::uuid'
    else 'null::uuid' end;

-- Runs one statement as a principal and returns 'ok:<rows>' or 'ERR:<sqlstate>:<message>'.
-- {u} {sale} {line} {shift} {subm} are replaced by the principal's own ids. Unless keep is
-- true the statement is rolled back, so cells do not affect each other.
create function pg_temp.run(p text, stmt text, keep boolean default false) returns text
language plpgsql as $f$
declare pr record; res text; n bigint; q text;
begin
  select * into pr from pg_temp.principals where name = p;
  q := replace(replace(replace(replace(replace(stmt,
    '{u}', pr.u),
    '{sale}', '''a1000000-0000-0000-0000-0000000000' || pr.ref || '''::uuid'),
    '{line}', '''b1000000-0000-0000-0000-0000000000' || pr.ref || '''::uuid'),
    '{shift}', '''51000000-0000-0000-0000-0000000000' || pr.ref || '''::uuid'),
    '{subm}', '''20000000-0000-0000-0000-0000000000' || pr.ref || '''::uuid');
  perform set_config('request.jwt.claims', pr.claims, true);
  execute format('set local role %I', pr.db_role);
  begin
    execute q;
    get diagnostics n = row_count;
    res := 'ok:' || n;
    if not keep then
      raise exception 'rollback' using errcode = 'ZZ001';
    end if;
  exception when others then
    if sqlstate <> 'ZZ001' then
      res := 'ERR:' || sqlstate || ':' || sqlerrm;
    end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

create function pg_temp.expand(tok text, obj text) returns text language sql as $$
  select case tok
    when 'P' then 'ERR:42501:permission denied for table ' || obj
    when 'PV' then 'ERR:42501:permission denied for view ' || obj
    when 'PF' then 'ERR:42501:permission denied for function ' || obj
    when 'RLS' then 'ERR:42501:new row violates row-level security policy for table "' || obj || '"'
    else tok end $$;

-- ---------------------------------------------------------------------------------------
-- THE MATRIX: tables and views (section C of the issue), one row per statement.
-- e_* = expected outcome per column of the matrix; null = not asserted for that column.
-- total = rows in the table, so ok:total reads "all" and a smaller ok:n reads "own".
-- ---------------------------------------------------------------------------------------
create temp table stmts (
  id serial primary key, obj text, op text, sql text, total int,
  e_admin text, e_buyer text, e_cashier text, e_none text, e_anon text, e_svc text, e_c4 text);
create function pg_temp.s(obj text, op text, sql text, total int,
  a text, b text, c text, n text, an text, sv text, c4 text default null) returns void
language sql as $$
  insert into stmts (obj, op, sql, total, e_admin, e_buyer, e_cashier, e_none, e_anon, e_svc, e_c4)
  values (obj, op, sql, total, a, b, c, n, an, sv, c4) $$;

-- profiles
select pg_temp.s('profiles', 'select', 'select id, role, active, display_name from public.profiles', 9,
  'ok:9', 'ok:1', 'ok:1', 'ok:1', 'P', 'ok:9');
select pg_temp.s('profiles', 'insert', $q$insert into public.profiles (id) values (gen_random_uuid())$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('profiles', 'update', $q$update public.profiles set role = 'admin'$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('profiles', 'delete', 'delete from public.profiles', null,
  'P', 'P', 'P', 'P', 'P', null);

-- items
select pg_temp.s('items', 'select', 'select * from public.items', 3,
  'ok:3', 'ok:3', 'ok:2', 'ok:0', 'P', 'ok:3');
select pg_temp.s('items', 'insert',
  $q$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'New', '1 pc', {u})$q$, null,
  'ok:1', 'ok:1', 'RLS', 'RLS', 'P', 'ok:1');
select pg_temp.s('items', 'update (granted columns)', $q$update public.items set name = 'Renamed'$q$, 3,
  'ok:3', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:3');
select pg_temp.s('items', 'update id', 'update public.items set id = gen_random_uuid()', null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('items', 'update created_by', 'update public.items set created_by = null', null,
  'P', 'P', 'P', 'P', 'P', 'ok:3');
select pg_temp.s('items', 'update created_at', 'update public.items set created_at = now()', null,
  'P', 'P', 'P', 'P', 'P', 'ok:3');
select pg_temp.s('items', 'delete', 'delete from public.items', null,
  'P', 'P', 'P', 'P', 'P', null);

-- purchase_submissions
select pg_temp.s('purchase_submissions', 'select', 'select * from public.purchase_submissions', 8,
  'ok:8', 'ok:1', 'ok:0', 'ok:0', 'P', 'ok:8');
select pg_temp.s('purchase_submissions', 'insert',
  $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at, gps_latitude, gps_longitude) values (gen_random_uuid(), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 100, null, null, {u}, now(), null, null)$q$, null,
  'RLS', 'ok:1', 'RLS', 'RLS', 'P', 'ok:1');
select pg_temp.s('purchase_submissions', 'insert naming status',
  $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, status) values (gen_random_uuid(), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 100, {u}, now(), 'approved')$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_submissions', 'insert naming rejection_reason',
  $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, rejection_reason) values (gen_random_uuid(), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 100, {u}, now(), null)$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_submissions', 'insert naming created_at',
  $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, created_at) values (gen_random_uuid(), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 100, {u}, now(), now())$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_submissions', 'update', 'update public.purchase_submissions set quantity = 2', null,
  'P', 'P', 'P', 'P', 'P', 'ok:8');
select pg_temp.s('purchase_submissions', 'delete', 'delete from public.purchase_submissions', null,
  'P', 'P', 'P', 'P', 'P', null);

-- inventory_batches
select pg_temp.s('inventory_batches', 'select', 'select * from public.inventory_batches', 2,
  'ok:2', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:2');
select pg_temp.s('inventory_batches', 'insert',
  $q$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000002', 1, 1, 1, 1, 'queued')$q$, null,
  'P', 'P', 'P', 'P', 'P', 'ok:1');
select pg_temp.s('inventory_batches', 'update', 'update public.inventory_batches set cost_price = 101', null,
  'P', 'P', 'P', 'P', 'P', 'ok:2');
select pg_temp.s('inventory_batches', 'delete', 'delete from public.inventory_batches', null,
  'P', 'P', 'P', 'P', 'P', null);

-- sales
select pg_temp.s('sales', 'select', 'select * from public.sales', 8,
  'ok:8', 'ok:0', 'ok:1', 'ok:0', 'P', 'ok:8');
select pg_temp.s('sales', 'insert',
  $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference) values (gen_random_uuid(), {u}, {shift}, '2026-11-14 10:00:00+00', 'cash', 'ref-new')$q$, null,
  'RLS', 'RLS', 'ok:1', 'RLS', 'P', 'ok:1');
select pg_temp.s('sales', 'update', $q$update public.sales set payment_method = 'card'$q$, null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sales is append-only');
select pg_temp.s('sales', 'delete', 'delete from public.sales', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sales is append-only');

-- sale_lines
select pg_temp.s('sale_lines', 'select', 'select * from public.sale_lines', 8,
  'ok:8', 'ok:0', 'ok:1', 'ok:0', 'P', 'ok:8');
select pg_temp.s('sale_lines', 'insert',
  $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (gen_random_uuid(), {sale}, '10000000-0000-0000-0000-000000000001', 1, 150)$q$, null,
  'RLS', 'RLS', 'ok:1', 'RLS', 'P', 'ok:1');
select pg_temp.s('sale_lines', 'update', 'update public.sale_lines set quantity = 5', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_lines is append-only');
select pg_temp.s('sale_lines', 'delete', 'delete from public.sale_lines', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_lines is append-only');

-- sale_line_allocations and sale_line_shortfalls
select pg_temp.s('sale_line_allocations', 'select', 'select * from public.sale_line_allocations', 8,
  'ok:8', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:8');
select pg_temp.s('sale_line_allocations', 'insert',
  $q$insert into public.sale_line_allocations (sale_line_id, batch_id, quantity, unit_cost, unit_price_expected) values ('b1000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-000000000003', 1, 1, 1)$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('sale_line_allocations', 'update', 'update public.sale_line_allocations set quantity = 5', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_line_allocations is append-only');
select pg_temp.s('sale_line_allocations', 'delete', 'delete from public.sale_line_allocations', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_line_allocations is append-only');
select pg_temp.s('sale_line_shortfalls', 'select', 'select * from public.sale_line_shortfalls', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:1');
select pg_temp.s('sale_line_shortfalls', 'insert',
  $q$insert into public.sale_line_shortfalls (sale_line_id, quantity) values ('b1000000-0000-0000-0000-0000000000a1', 1)$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('sale_line_shortfalls', 'update', 'update public.sale_line_shortfalls set quantity = 5', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_line_shortfalls is append-only');
select pg_temp.s('sale_line_shortfalls', 'delete', 'delete from public.sale_line_shortfalls', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:sale_line_shortfalls is append-only');

-- flags (every type, cash_variance included)
select pg_temp.s('flags', 'select', 'select * from public.flags', 12,
  'ok:12', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:12');
select pg_temp.s('flags', 'insert',
  $q$insert into public.flags (type, reference_type, reference_id, details) values ('refund', 'refund', gen_random_uuid(), '{}')$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('flags', 'update', $q$update public.flags set status = 'open'$q$, null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:flags is append-only: only an open flag can be resolved');
select pg_temp.s('flags', 'delete', 'delete from public.flags', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:flags is append-only');

-- refunds
select pg_temp.s('refunds', 'select', 'select * from public.refunds', 8,
  'ok:8', 'ok:0', 'ok:1', 'ok:0', 'P', 'ok:8');
select pg_temp.s('refunds', 'insert',
  $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), {line}, 1, 'again', 'cash', {u}, '2026-11-14 10:00:00+00')$q$, null,
  'ok:1', 'RLS', 'ok:1', 'RLS', 'P', 'ok:1');
select pg_temp.s('refunds', 'update', 'update public.refunds set quantity = 5', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:refunds is append-only');
select pg_temp.s('refunds', 'delete', 'delete from public.refunds', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:refunds is append-only');

-- stock_adjustments
select pg_temp.s('stock_adjustments', 'select', 'select * from public.stock_adjustments', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:1');
select pg_temp.s('stock_adjustments', 'insert',
  $q$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by) values ('30000000-0000-0000-0000-000000000001', -1, 'damaged', 'again', {u})$q$, null,
  'P', 'P', 'P', 'P', 'P', 'ok:1');
select pg_temp.s('stock_adjustments', 'update', 'update public.stock_adjustments set quantity_change = -2', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:stock_adjustments is append-only');
select pg_temp.s('stock_adjustments', 'delete', 'delete from public.stock_adjustments', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:stock_adjustments is append-only');

-- audit_log (#45): only an active Admin reads; service_role may insert directly; append-only.
select pg_temp.s('audit_log', 'select', 'select * from public.audit_log where id = ''a0d17000-0000-0000-0000-000000000001''', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:1');
select pg_temp.s('audit_log', 'insert',
  $q$insert into public.audit_log (actor_id, action, target_type, target_id, before, after) values ({u}, 'flag_resolved', 'flag', gen_random_uuid(), null, '{}')$q$, null,
  'P', 'P', 'P', 'P', 'P', 'ok:1');
select pg_temp.s('audit_log', 'update', 'update public.audit_log set id = id', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:audit_log is append-only');
select pg_temp.s('audit_log', 'delete', 'delete from public.audit_log', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:audit_log is append-only');

-- refund_allocations
select pg_temp.s('refund_allocations', 'select', 'select * from public.refund_allocations', 8,
  'ok:8', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:8');
select pg_temp.s('refund_allocations', 'insert',
  $q$insert into public.refund_allocations (refund_id, quantity) values ('e1000000-0000-0000-0000-0000000000a1', 1)$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('refund_allocations', 'update', 'update public.refund_allocations set quantity = 5', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:refund_allocations is append-only');
select pg_temp.s('refund_allocations', 'delete', 'delete from public.refund_allocations', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:refund_allocations is append-only');

-- shifts
select pg_temp.s('shifts', 'select named columns', 'select id, expected_cash from public.shifts', 9,
  'P', 'P', 'P', 'P', 'P', 'ok:9');
select pg_temp.s('shifts', 'select *', 'select * from public.shifts', 9,
  'P', 'P', 'P', 'P', 'P', 'ok:9');
select pg_temp.s('shifts', 'insert',
  $q$insert into public.shifts (id, opened_at, opening_float) values (gen_random_uuid(), now(), 0)$q$, null,
  'RLS', 'RLS', 'ok:1', 'RLS', 'P', null);
select pg_temp.s('shifts', 'insert returning',
  $q$insert into public.shifts (id, opened_at, opening_float) values (gen_random_uuid(), now(), 0) returning id$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('shifts', 'insert naming ' || c,
  format($q$insert into public.shifts (id, opened_at, opening_float, %s) values (gen_random_uuid(), now(), 0, %s)$q$, c, v), null,
  'P', 'P', 'P', 'P', 'P', null)
from (values
  ('cashier_id', '{u}'), ('closed_at', 'now()'), ('counted_cash', '0'), ('expected_cash', '0'),
  ('cash_variance', '0'), ('card_total', '0'), ('mobile_money_total', '0'),
  ('recalculated_at', 'now()'), ('created_at', 'now()')) as t(c, v);
select pg_temp.s('shifts', 'update', 'update public.shifts set opening_float = 1', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:shifts: id, cashier_id, opened_at, opening_float and created_at never change');
select pg_temp.s('shifts', 'delete', 'delete from public.shifts', null,
  'P', 'P', 'P', 'P', 'P', 'ERR:23000:shifts is append-only');

-- purchase_photos (#20): closed to everyone but the owner and service_role (not asserted here).
select pg_temp.s('purchase_photos', 'select', 'select * from public.purchase_photos', null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_photos', 'insert',
  $q$insert into public.purchase_photos (path, uploaded_at) values ('x/y.jpg', now())$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_photos', 'update', $q$update public.purchase_photos set last_error = 'x'$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_photos', 'update phash', $q$update public.purchase_photos set phash = repeat('a', 16)$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_photos', 'update phash_skipped', $q$update public.purchase_photos set phash_skipped = 'flat'$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('purchase_photos', 'delete', 'delete from public.purchase_photos', null,
  'P', 'P', 'P', 'P', 'P', null);

-- item_price_state (#128): derived table for the sync service; no API role may touch it (the c4
-- column is passed explicitly, otherwise the cell is skipped). service_role and the owner can
-- read it: one row per fixture item. Their insert, update and delete are not asserted.
select pg_temp.s('item_price_state', 'select', 'select * from public.item_price_state', 3,
  'P', 'P', 'P', 'P', 'P', 'ok:3', 'P');
select pg_temp.s('item_price_state', 'insert',
  $q$insert into public.item_price_state (item_id, stock_state) values (gen_random_uuid(), 'out')$q$, null,
  'P', 'P', 'P', 'P', 'P', null, 'P');
select pg_temp.s('item_price_state', 'update', $q$update public.item_price_state set stock_state = 'ok'$q$, null,
  'P', 'P', 'P', 'P', 'P', null, 'P');
select pg_temp.s('item_price_state', 'delete', 'delete from public.item_price_state', null,
  'P', 'P', 'P', 'P', 'P', null, 'P');

-- device_tokens (#61): an active Admin reads their own rows; every write goes through
-- register_device_token and unregister_device_token (function matrix below).
select pg_temp.s('device_tokens', 'select', 'select * from public.device_tokens', 2,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'P', 'ok:2');
select pg_temp.s('device_tokens', 'insert',
  $q$insert into public.device_tokens (user_id, token) values ({u}, 'ExponentPushToken[matrixnew]')$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('device_tokens', 'update', $q$update public.device_tokens set token = 'ExponentPushToken[matrixupd]'$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('device_tokens', 'delete', 'delete from public.device_tokens', null,
  'P', 'P', 'P', 'P', 'P', null);

-- low_stock_state and push_outbox (#61): closed to every API role. service_role and the owner
-- can read them (the Edge Function reads the outbox); their writes are not asserted.
select pg_temp.s(t, 'select', 'select * from public.' || t, null, 'P', 'P', 'P', 'P', 'P', null)
from unnest(array['low_stock_state', 'push_outbox']) t;
select pg_temp.s(t, 'delete', 'delete from public.' || t, null, 'P', 'P', 'P', 'P', 'P', null)
from unnest(array['low_stock_state', 'push_outbox']) t;
select pg_temp.s('low_stock_state', 'insert',
  $q$insert into public.low_stock_state (item_id) values ('10000000-0000-0000-0000-000000000002')$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('low_stock_state', 'update', 'update public.low_stock_state set pending_txid = 1', null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('push_outbox', 'insert',
  $q$insert into public.push_outbox (kind, title, body) values ('low_stock', 'Low stock', 'x')$q$, null,
  'P', 'P', 'P', 'P', 'P', null);
select pg_temp.s('push_outbox', 'update', $q$update public.push_outbox set body = 'y'$q$, null,
  'P', 'P', 'P', 'P', 'P', null);

-- report_email_log (#66): closed to every API role; only service_role (the Edge Function) reads and
-- inserts, which is not asserted here (pgTAP report_email.test.sql does).
select pg_temp.s('report_email_log', op, q, null, 'P', 'P', 'P', 'P', 'P', null)
from (values ('select', 'select * from public.report_email_log'),
  ('delete', 'delete from public.report_email_log'),
  ('insert', $q$insert into public.report_email_log (period_start, period_end, status) values ('2020-01-06', '2020-01-12', 'sent')$q$),
  ('update', $q$update public.report_email_log set error = 'x'$q$)) v(op, q);

-- views
select pg_temp.s('my_shifts', 'select',
  'select id, opened_at, opening_float, closed_at, counted_cash, created_at from public.my_shifts', 9,
  'ok:1', 'ok:1', 'ok:1', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('my_shifts', 'insert', 'insert into public.my_shifts (id) values (gen_random_uuid())', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('my_shifts', 'update', 'update public.my_shifts set opening_float = 1', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('my_shifts', 'delete', 'delete from public.my_shifts', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shifts', 'select', 'select * from public.admin_shifts', 9,
  'ok:9', 'ok:0', 'ok:0', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('admin_shifts', 'insert', 'insert into public.admin_shifts (id) values (gen_random_uuid())', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shifts', 'update', 'update public.admin_shifts set opening_float = 1', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shifts', 'delete', 'delete from public.admin_shifts', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);

-- admin_audit_log (#45): the Admin check is inside the view; the owner and service_role have no
-- Admin identity, so they read 0 rows.
select pg_temp.s('admin_audit_log', 'select', 'select * from public.admin_audit_log where id = ''a0d17000-0000-0000-0000-000000000001''', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('admin_audit_log', 'insert', 'insert into public.admin_audit_log (id) values (gen_random_uuid())', null,
  'ERR:55000:cannot insert into view "admin_audit_log"', 'ERR:55000:cannot insert into view "admin_audit_log"', 'ERR:55000:cannot insert into view "admin_audit_log"', 'ERR:55000:cannot insert into view "admin_audit_log"', 'ERR:55000:cannot insert into view "admin_audit_log"', null);
select pg_temp.s('admin_audit_log', 'update', $q$update public.admin_audit_log set action = 'flag_resolved'$q$, null,
  'ERR:55000:cannot update view "admin_audit_log"', 'ERR:55000:cannot update view "admin_audit_log"', 'ERR:55000:cannot update view "admin_audit_log"', 'ERR:55000:cannot update view "admin_audit_log"', 'ERR:55000:cannot update view "admin_audit_log"', null);
select pg_temp.s('admin_audit_log', 'delete', 'delete from public.admin_audit_log', null,
  'ERR:55000:cannot delete from view "admin_audit_log"', 'ERR:55000:cannot delete from view "admin_audit_log"', 'ERR:55000:cannot delete from view "admin_audit_log"', 'ERR:55000:cannot delete from view "admin_audit_log"', 'ERR:55000:cannot delete from view "admin_audit_log"', null);

-- Price and stock views (#17). The fixtures have two active items; the sale fixtures leave
-- Sardines at stock 0 (d1 sells 10 of 5), so it is the one low item and needs all 20.
select pg_temp.s('item_prices', 'select', 'select * from public.item_prices', 2,
  'ok:2', 'ok:2', 'ok:2', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('item_prices', 'insert', 'insert into public.item_prices (id) values (gen_random_uuid())', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('item_prices', 'update', $q$update public.item_prices set name = 'x'$q$, null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('item_prices', 'delete', 'delete from public.item_prices', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_low_stock', 'select', 'select * from public.admin_low_stock', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('admin_low_stock', 'insert', 'insert into public.admin_low_stock (id) values (gen_random_uuid())', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_low_stock', 'update', $q$update public.admin_low_stock set name = 'x'$q$, null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_low_stock', 'delete', 'delete from public.admin_low_stock', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shopping_list', 'select', 'select * from public.admin_shopping_list', 1,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'PV', 'ok:0');
select pg_temp.s('admin_shopping_list', 'insert', 'insert into public.admin_shopping_list (id) values (gen_random_uuid())', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shopping_list', 'update', $q$update public.admin_shopping_list set name = 'x'$q$, null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);
select pg_temp.s('admin_shopping_list', 'delete', 'delete from public.admin_shopping_list', null,
  'PV', 'PV', 'PV', 'PV', 'PV', null);

-- TRUNCATE, with and without cascade, on all 20 tables: P for everyone but the owner and
-- service_role. The append-only tables also stop those two (statement triggers, 23000).
select pg_temp.s(t, 'truncate' || x,
  'truncate public.' || t || x, null, 'P', 'P', 'P', 'P', 'P',
  case when t = 'audit_log' or x = ' cascade' and t in ('sales', 'sale_lines', 'sale_line_allocations',
    'sale_line_shortfalls', 'flags', 'refunds', 'refund_allocations', 'shifts', 'purchase_photos', 'stock_adjustments')
    then 'ERR:23000:' || t || ' is append-only' end)
from unnest(array['profiles', 'items', 'purchase_submissions', 'inventory_batches', 'sales',
  'sale_lines', 'sale_line_allocations', 'sale_line_shortfalls', 'flags', 'refunds',
  'refund_allocations', 'shifts', 'purchase_photos', 'item_price_state', 'stock_adjustments',
  'audit_log', 'device_tokens', 'low_stock_state', 'push_outbox', 'report_email_log']) t, unnest(array['', ' cascade']) x;

-- Exceptions to the column rule: the profiles row of a user with no profile or no sub does
-- not exist, so "own" is 0 rows for them.
create temp table ovr (obj text, op text, principal text, expect text);
insert into ovr values
  ('profiles', 'select', 'no_profile', 'ok:0'),
  ('profiles', 'select', 'no_sub', 'ok:0');

-- Cashier c4 (an open shift) and the one-principal-each cells are added in the function
-- matrix below. Expand to one expected result per (statement, principal).
create temp table cells as
select s.id as sid, p.name as principal, s.obj, s.op, s.sql, s.total, x.tok,
  pg_temp.expand(x.tok, s.obj) as expected
from stmts s
cross join principals p
left join ovr o on o.obj = s.obj and o.op = s.op and o.principal = p.name
cross join lateral (select coalesce(o.expect, case p.category
  when 'admin' then s.e_admin when 'buyer' then s.e_buyer when 'cashier' then s.e_cashier
  when 'none' then s.e_none when 'anon' then s.e_anon when 'svc' then s.e_svc
  when 'c4' then s.e_c4 end) as tok) x
where x.tok is not null;

-- ---------------------------------------------------------------------------------------
-- THE MATRIX: functions (section D). anon/authenticated execute are literal.
-- ---------------------------------------------------------------------------------------
create temp table m_funcs (name text primary key, anon_exec boolean, auth_exec boolean);
insert into m_funcs values
  ('approve_submission', false, true), ('reject_submission', false, true),
  ('resolve_flag', false, true), ('recalculate_shift', false, true),
  ('admin_profit_report', false, true), ('admin_profit_report_items', false, true),
  ('close_shift', false, true), ('record_sale', false, true), ('current_app_role', true, true),
  ('shift_totals', false, false), ('raise_cash_variance_flag', false, false),
  ('handle_new_user', false, false), ('purchase_submissions_before_write', false, false),
  ('sales_before_insert', false, false), ('sales_shift_rules', false, false),
  ('sale_lines_before_insert', false, false),
  ('prevent_sales_change', false, false), ('sale_lines_allocate', false, false),
  ('sale_lines_raise_flags', false, false), ('prevent_flags_change', false, false),
  ('refunds_before_insert', false, false), ('refunds_return_stock', false, false),
  ('shifts_before_insert', false, false), ('shifts_guard_update', false, false),
  ('pending_purchase_photos', false, false), ('record_purchase_photo_hash', false, false),
  ('record_purchase_photo_failure', false, false), ('check_pending_purchase_photos', false, false),
  ('check_purchase_photo', false, false), ('purchase_photos_record_upload', false, false),
  ('record_purchase_photo_phash', false, false), ('phash_distance', false, false),
  ('purchase_submissions_check_photo', false, false), ('purchase_photos_guard_update', false, false),
  ('item_price_state_refresh', false, false), ('item_price_state_sync', false, false),
  ('adjust_stock', false, true), ('inventory_batches_set_active', false, false),
  ('admin_assign_new_user', false, false), ('admin_set_user_role', false, false),
  ('admin_set_user_active', false, false), ('admin_set_user_display_name', false, false), ('audit_write', false, false),
  ('admin_merge_items', false, true), ('purchase_submissions_redirect_merged', false, false),
  ('register_device_token', false, true), ('unregister_device_token', false, true),
  ('low_stock_dispatch', false, false), ('low_stock_sync', false, false),
  ('low_stock_batches_changed', false, false), ('low_stock_items_changed', false, false),
  ('low_stock_flush', false, false),
  ('report_email_data', false, false), ('report_email_dispatch', false, false),
  ('audit_items_insert', false, false), ('audit_items_update', false, false),
  ('audit_password_changed', false, false);

-- Function behaviour per principal. Non-admins (and service_role, no user) get 42501 from the
-- function itself before any id lookup, so an unknown id still gives 42501 and not P0002.
-- The Admin cell is the happy path; unknown ids give P0002 for the Admin.
create function pg_temp.f(obj text, op text, sql text, a text, b text, c text, n text, an text,
  sv text, c4 text default null) returns void language sql as $$
  select pg_temp.s(obj, op, sql, null, a, b, c, n, an, sv, c4) $$;

select pg_temp.f('approve_submission', 'execute', $q$select public.approve_submission('20000000-0000-0000-0000-0000000000b1', 150)$q$,
  'ok:1', 'ERR:42501:only an active admin can approve a submission',
  'ERR:42501:only an active admin can approve a submission',
  'ERR:42501:only an active admin can approve a submission', 'PF',
  'ERR:42501:only an active admin can approve a submission');
select pg_temp.f('approve_submission', 'execute unknown id', $q$select public.approve_submission('99999999-0000-0000-0000-000000000099', 150)$q$,
  'ERR:P0002:submission 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only an active admin can approve a submission',
  'ERR:42501:only an active admin can approve a submission',
  'ERR:42501:only an active admin can approve a submission', 'PF',
  'ERR:42501:only an active admin can approve a submission');
select pg_temp.f('reject_submission', 'execute', $q$select public.reject_submission('20000000-0000-0000-0000-0000000000b1', 'no')$q$,
  'ok:1', 'ERR:42501:only an active admin can reject a submission',
  'ERR:42501:only an active admin can reject a submission',
  'ERR:42501:only an active admin can reject a submission', 'PF',
  'ERR:42501:only an active admin can reject a submission');
select pg_temp.f('reject_submission', 'execute unknown id', $q$select public.reject_submission('99999999-0000-0000-0000-000000000099', 'no')$q$,
  'ERR:P0002:submission 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only an active admin can reject a submission',
  'ERR:42501:only an active admin can reject a submission',
  'ERR:42501:only an active admin can reject a submission', 'PF',
  'ERR:42501:only an active admin can reject a submission');
select pg_temp.f('resolve_flag', 'execute', $q$select public.resolve_flag('f1a90000-0000-0000-0000-000000000001', 'checked')$q$,
  'ok:1', 'ERR:42501:only an active admin can resolve a flag',
  'ERR:42501:only an active admin can resolve a flag',
  'ERR:42501:only an active admin can resolve a flag', 'PF',
  'ERR:42501:only an active admin can resolve a flag');
select pg_temp.f('resolve_flag', 'execute unknown id', $q$select public.resolve_flag('99999999-0000-0000-0000-000000000099', 'checked')$q$,
  'ERR:P0002:flag 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only an active admin can resolve a flag',
  'ERR:42501:only an active admin can resolve a flag',
  'ERR:42501:only an active admin can resolve a flag', 'PF',
  'ERR:42501:only an active admin can resolve a flag');
select pg_temp.f('recalculate_shift', 'execute', $q$select * from public.recalculate_shift('51000000-0000-0000-0000-0000000000c1')$q$,
  'ok:1', 'ERR:42501:only an active admin can recalculate a shift',
  'ERR:42501:only an active admin can recalculate a shift',
  'ERR:42501:only an active admin can recalculate a shift', 'PF',
  'ERR:42501:only an active admin can recalculate a shift');
select pg_temp.f('recalculate_shift', 'execute unknown id', $q$select * from public.recalculate_shift('99999999-0000-0000-0000-000000000099')$q$,
  'ERR:P0002:shift 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only an active admin can recalculate a shift',
  'ERR:42501:only an active admin can recalculate a shift',
  'ERR:42501:only an active admin can recalculate a shift', 'PF',
  'ERR:42501:only an active admin can recalculate a shift');
select pg_temp.f('admin_profit_report', 'execute', $q$select * from public.admin_profit_report('range', '2026-11-01', '2026-11-30')$q$,
  'ok:1', 'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report', 'PF',
  'ERR:42501:only an active admin can read the profit report');
select pg_temp.f('admin_profit_report', 'execute bad period', $q$select * from public.admin_profit_report('year', '2026-11-01', '2026-11-30')$q$,
  'ERR:22023:period must be day, week, month or range', 'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report', 'PF',
  'ERR:42501:only an active admin can read the profit report');
select pg_temp.f('admin_profit_report_items', 'execute', $q$select * from public.admin_profit_report_items('2026-11-01', '2026-11-30')$q$,
  'ok:2', 'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report', 'PF',
  'ERR:42501:only an active admin can read the profit report');
select pg_temp.f('admin_profit_report_items', 'execute end before start', $q$select * from public.admin_profit_report_items('2026-11-30', '2026-11-01')$q$,
  'ERR:22023:end_date must not be before start_date', 'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report',
  'ERR:42501:only an active admin can read the profit report', 'PF',
  'ERR:42501:only an active admin can read the profit report');
-- close_shift: only the owning cashier (c4, open shift) succeeds; any other principal with a
-- role, Admin included, gets 42501; no role, inactive and service_role get a different message.
select pg_temp.f('close_shift', 'execute', $q$select * from public.close_shift('51000000-0000-0000-0000-0000000000c4', 0)$q$,
  'ERR:42501:a shift can only be closed by its own cashier',
  'ERR:42501:a shift can only be closed by its own cashier',
  'ERR:42501:a shift can only be closed by its own cashier',
  'ERR:42501:only a signed-in user with a role can close a shift', 'PF',
  'ERR:42501:only a signed-in user with a role can close a shift', 'ok:1');
select pg_temp.f('close_shift', 'execute unknown id', $q$select * from public.close_shift('99999999-0000-0000-0000-000000000099', 0)$q$,
  'ERR:P0002:shift 99999999-0000-0000-0000-000000000099 not found',
  'ERR:P0002:shift 99999999-0000-0000-0000-000000000099 not found',
  'ERR:P0002:shift 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only a signed-in user with a role can close a shift', 'PF',
  'ERR:42501:only a signed-in user with a role can close a shift',
  'ERR:P0002:shift 99999999-0000-0000-0000-000000000099 not found');
-- current_app_role: executable by everyone; returns the role, or null for anonymous, no
-- role, no profile and inactive.
select pg_temp.f('current_app_role', 'is admin', $q$select 1 where public.current_app_role() = 'admin'$q$,
  'ok:1', 'ok:0', 'ok:0', 'ok:0', 'ok:0', 'ok:0');
select pg_temp.f('current_app_role', 'is buyer', $q$select 1 where public.current_app_role() = 'buyer'$q$,
  'ok:0', 'ok:1', 'ok:0', 'ok:0', 'ok:0', 'ok:0');
select pg_temp.f('current_app_role', 'is cashier', $q$select 1 where public.current_app_role() = 'cashier'$q$,
  'ok:0', 'ok:0', 'ok:1', 'ok:0', 'ok:0', 'ok:0', 'ok:1');
select pg_temp.f('current_app_role', 'is null', $q$select 1 where public.current_app_role() is null$q$,
  'ok:0', 'ok:0', 'ok:0', 'ok:1', 'ok:1', 'ok:1');
-- Internal helpers: nobody but the owner and service_role.
select pg_temp.f('shift_totals', 'execute', $q$select * from public.shift_totals('51000000-0000-0000-0000-0000000000c4')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('inventory_batches_set_active', 'execute',
  $q$select public.inventory_batches_set_active('10000000-0000-0000-0000-000000000001')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('adjust_stock', 'execute',
  $q$select public.adjust_stock('30000000-0000-0000-0000-000000000001', -1, 'damaged', 'matrix')$q$,
  'ok:1', 'ERR:42501:only an active admin can adjust stock',
  'ERR:42501:only an active admin can adjust stock', 'ERR:42501:only an active admin can adjust stock',
  'PF', 'ERR:42501:only an active admin can adjust stock');
select pg_temp.f('adjust_stock', 'execute unknown batch',
  $q$select public.adjust_stock('99999999-0000-0000-0000-000000000099', -1, 'damaged', 'matrix')$q$,
  'ERR:P0002:batch 99999999-0000-0000-0000-000000000099 not found',
  'ERR:42501:only an active admin can adjust stock', 'ERR:42501:only an active admin can adjust stock',
  'ERR:42501:only an active admin can adjust stock', 'PF', 'ERR:42501:only an active admin can adjust stock');
select pg_temp.f('raise_cash_variance_flag', 'execute', $q$select public.raise_cash_variance_flag('51000000-0000-0000-0000-0000000000c4', 1, 2, -1)$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
-- Trigger functions: not callable (42501); service_role passes the privilege check and then
-- Postgres refuses to call a trigger function directly.
select pg_temp.f(t, 'execute', 'select public.' || t || '()',
  'PF', 'PF', 'PF', 'PF', 'PF', 'ERR:0A000:trigger functions can only be called as triggers')
from unnest(array['handle_new_user', 'purchase_submissions_before_write', 'sales_before_insert',
  'sale_lines_before_insert', 'prevent_sales_change', 'sale_lines_allocate',
  'sale_lines_raise_flags', 'prevent_flags_change', 'refunds_before_insert',
  'refunds_return_stock', 'shifts_before_insert', 'shifts_guard_update']) t;

-- Photo integrity (#20). The four service functions: execute for service_role only. The check
-- function and the three trigger functions: nobody, service_role included (only the owner).
select pg_temp.f('pending_purchase_photos', 'execute', 'select public.pending_purchase_photos(20)',
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:0');
select pg_temp.f('record_purchase_photo_hash', 'execute',
  $q$select public.record_purchase_photo_hash('no/such.jpg', repeat('a', 64))$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ERR:P0002:purchase photo no/such.jpg not found');
select pg_temp.f('record_purchase_photo_failure', 'execute',
  $q$select public.record_purchase_photo_failure('no/such.jpg', 'x')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ERR:P0002:purchase photo no/such.jpg not found');
select pg_temp.f('check_pending_purchase_photos', 'execute', 'select public.check_pending_purchase_photos()',
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('check_purchase_photo', 'execute', 'select public.check_purchase_photo(gen_random_uuid())',
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
-- Near-duplicate photos (#57): a fifth service function and an internal distance function.
select pg_temp.f('record_purchase_photo_phash', 'execute',
  $q$select public.record_purchase_photo_phash('no/such.jpg', repeat('a', 16), null)$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ERR:P0002:purchase photo no/such.jpg not found');
select pg_temp.f('phash_distance', 'execute',
  $q$select public.phash_distance('0000000000000000', '0000000000000001')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f(t, 'execute', 'select public.' || t || '()',
  'PF', 'PF', 'PF', 'PF', 'PF', 'ERR:0A000:trigger functions can only be called as triggers')
from unnest(array['purchase_photos_record_upload', 'purchase_submissions_check_photo',
  'purchase_photos_guard_update', 'purchase_submissions_redirect_merged',
  'audit_items_insert', 'audit_items_update']) t;
-- service_role is not the owner: it cannot execute the internal functions (the owner can).
insert into ovr values
  ('check_purchase_photo', 'execute', 'service_role', 'PF'),
  ('phash_distance', 'execute', 'service_role', 'PF'),
  ('purchase_photos_record_upload', 'execute', 'service_role', 'PF'),
  ('purchase_submissions_check_photo', 'execute', 'service_role', 'PF'),
  ('purchase_photos_guard_update', 'execute', 'service_role', 'PF'),
  ('purchase_submissions_redirect_merged', 'execute', 'service_role', 'PF'),
  ('audit_items_insert', 'execute', 'service_role', 'PF'),
  ('audit_items_update', 'execute', 'service_role', 'PF');

-- Push notification (#61). register_device_token and unregister_device_token are for signed-in
-- users (an Admin registers; any signed-in user may remove their own row on sign-out). The
-- internal functions are executable by nobody, service_role included.
-- record_sale (#109): only a signed-in cashier records a sale; every other signed-in principal
-- gets 42501 from the function before anything is written. The cashier cells use their own
-- shift (device_time 09:00 is inside it); service_role and the owner use the Admin a1's shift
-- with cashier_id a1 (no signed-in user, so the sent cashier_id is kept); no_sub has no cashier
-- at all and hits the not-null constraint.
select pg_temp.f('record_sale', 'execute',
  $q$select public.record_sale(
    jsonb_build_object('id', gen_random_uuid(), 'cashier_id', {u}, 'shift_id', {shift},
      'device_time', '2026-11-14 09:00:00+00'::timestamptz, 'payment_method', 'cash'),
    jsonb_build_array(jsonb_build_object('id', gen_random_uuid(),
      'item_id', '10000000-0000-0000-0000-000000000001', 'quantity', 1, 'charged_unit_price', 150)))$q$,
  'ERR:42501:only a cashier can record a sale', 'ERR:42501:only a cashier can record a sale',
  'ok:1', 'ERR:42501:only a cashier can record a sale', 'PF', 'ok:1', 'ok:1');
insert into ovr values ('record_sale', 'execute', 'no_sub',
  'ERR:23502:null value in column "cashier_id" of relation "sales" violates not-null constraint');

select pg_temp.f('register_device_token', 'execute',
  $q$select public.register_device_token('ExponentPushToken[matrixreg]')$q$,
  'ok:1', 'ERR:42501:only an active admin can register a device',
  'ERR:42501:only an active admin can register a device',
  'ERR:42501:only an active admin can register a device', 'PF',
  'ERR:42501:only an active admin can register a device');
select pg_temp.f('unregister_device_token', 'execute',
  $q$select public.unregister_device_token('ExponentPushToken[matrixa1]')$q$,
  'ok:1', 'ok:1', 'ok:1', 'ok:1', 'PF', 'ok:1');
select pg_temp.f(t, 'execute', q, 'PF', 'PF', 'PF', 'PF', 'PF', null)
from (values ('low_stock_dispatch', 'select public.low_stock_dispatch(1)'),
  ('low_stock_sync', 'select public.low_stock_sync(array[gen_random_uuid()], array[]::uuid[])'),
  ('low_stock_batches_changed', 'select public.low_stock_batches_changed()'),
  ('low_stock_items_changed', 'select public.low_stock_items_changed()'),
  ('low_stock_flush', 'select public.low_stock_flush()')) v(t, q);

-- Weekly report email (#66). report_email_data is for service_role only (the Edge Function);
-- report_email_dispatch is run by pg_cron as the owner and is executable by nobody else.
select pg_temp.f('report_email_data', 'execute',
  $q$select public.report_email_data('2020-01-06', '2020-01-12')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('report_email_dispatch', 'execute', 'select public.report_email_dispatch()',
  'PF', 'PF', 'PF', 'PF', 'PF', null);

-- User management (#44). Execute for service_role only (the Edge Function). service_role and
-- the owner run as actor a1 (an active Admin) on the target d1.
select pg_temp.f('admin_assign_new_user', 'execute',
  $q$select public.admin_assign_new_user('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('admin_set_user_role', 'execute',
  $q$select public.admin_set_user_role('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
select pg_temp.f('admin_set_user_active', 'execute',
  $q$select public.admin_set_user_active('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', false)$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');

select pg_temp.f('admin_set_user_display_name', 'execute',
  $q$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'Ama')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');

-- Audit log (#45). audit_write: nobody but the owner, service_role included.
select pg_temp.f('audit_write', 'execute',
  $q$select public.audit_write('00000000-0000-0000-0000-0000000000a1', 'flag_resolved', 'flag', gen_random_uuid(), null, '{}')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');
insert into ovr values ('audit_write', 'execute', 'service_role', 'PF');

-- Self-service password change (#71). Execute for service_role only (the Edge Function); the
-- owner and service_role audit the active Admin a1.
select pg_temp.f('audit_password_changed', 'execute',
  $q$select public.audit_password_changed('00000000-0000-0000-0000-0000000000a1')$q$,
  'PF', 'PF', 'PF', 'PF', 'PF', 'ok:1');

-- Merge duplicate items (#58): an active Admin merges item 2 into item 1 (rolled back like every
-- cell); everyone else gets 42501 from the function, anon from the missing grant.
select pg_temp.f('admin_merge_items', 'execute',
  $q$select public.admin_merge_items('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002')$q$,
  'ok:1', 'ERR:42501:only an active admin can merge items',
  'ERR:42501:only an active admin can merge items', 'ERR:42501:only an active admin can merge items',
  'PF', 'ERR:42501:only an active admin can merge items');

-- Rebuild the cells now that the function rows exist (the first build above is replaced).
drop table cells;
create temp table cells as
select s.id as sid, p.name as principal, s.obj, s.op, s.sql, s.total, x.tok,
  pg_temp.expand(x.tok, s.obj) as expected
from stmts s
cross join principals p
left join ovr o on o.obj = s.obj and o.op = s.op and o.principal = p.name
cross join lateral (select coalesce(o.expect, case p.category
  when 'admin' then s.e_admin when 'buyer' then s.e_buyer when 'cashier' then s.e_cashier
  when 'none' then s.e_none when 'anon' then s.e_anon when 'svc' then s.e_svc
  when 'c4' then s.e_c4 end) as tok) x
where x.tok is not null;

-- Legend code for the description of an assertion.
create function pg_temp.legend(tok text, total int) returns text language sql as $$
  select case
    when tok in ('P', 'PV', 'PF') then 'P'
    when tok = 'RLS' then 'RLS'
    when tok = 'ok:0' then '0 rows'
    when tok like 'ok:%' and total is not null and substr(tok, 4)::int = total then 'all'
    when tok like 'ok:%' and total is not null then 'own'
    when tok like 'ok:%' then 'allowed'
    else split_part(tok, ':', 2) end $$;

-- ---------------------------------------------------------------------------------------
-- Literal grants, policies and relations the catalog must equal (section C).
-- ---------------------------------------------------------------------------------------
create temp table m_rels (name text primary key, kind text);
insert into m_rels values
  ('profiles', 'r'), ('items', 'r'), ('purchase_submissions', 'r'), ('inventory_batches', 'r'),
  ('sales', 'r'), ('sale_lines', 'r'), ('sale_line_allocations', 'r'),
  ('sale_line_shortfalls', 'r'), ('flags', 'r'), ('refunds', 'r'), ('refund_allocations', 'r'),
  ('shifts', 'r'), ('purchase_photos', 'r'), ('item_price_state', 'r'), ('stock_adjustments', 'r'), ('audit_log', 'r'), ('device_tokens', 'r'), ('low_stock_state', 'r'), ('push_outbox', 'r'), ('report_email_log', 'r'), ('my_shifts', 'v'), ('admin_shifts', 'v'),
  ('item_prices', 'v'), ('admin_low_stock', 'v'), ('admin_shopping_list', 'v'),
  ('admin_audit_log', 'v');

-- (object, grantee, privilege, column); column null = table-level. anon, public: none.
create temp table m_grants (obj text, grantee text, priv text, col text);
insert into m_grants
select t, 'authenticated', 'SELECT', null
from unnest(array['profiles', 'items', 'purchase_submissions', 'inventory_batches', 'sales',
  'sale_lines', 'sale_line_allocations', 'sale_line_shortfalls', 'flags', 'refunds',
  'refund_allocations', 'stock_adjustments', 'audit_log', 'device_tokens', 'my_shifts', 'admin_shifts', 'item_prices',
  'admin_low_stock', 'admin_shopping_list', 'admin_audit_log']) t;
insert into m_grants
select 'items', 'authenticated', 'INSERT', c
from unnest(array['id', 'name', 'barcode', 'unit', 'reorder_threshold', 'target_stock', 'active', 'created_by']) c;
insert into m_grants
select 'items', 'authenticated', 'UPDATE', c
from unnest(array['name', 'barcode', 'unit', 'reorder_threshold', 'target_stock', 'active']) c;
insert into m_grants
select 'purchase_submissions', 'authenticated', 'INSERT', c
from unnest(array['id', 'mode', 'item_id', 'quantity', 'unit_cost', 'total_paid', 'photo_path',
  'buyer_id', 'captured_at', 'gps_latitude', 'gps_longitude']) c;
insert into m_grants
select 'sales', 'authenticated', 'INSERT', c
from unnest(array['id', 'cashier_id', 'shift_id', 'device_time', 'payment_method', 'payment_reference']) c;
insert into m_grants
select 'sale_lines', 'authenticated', 'INSERT', c
from unnest(array['id', 'sale_id', 'item_id', 'quantity', 'charged_unit_price']) c;
insert into m_grants
select 'refunds', 'authenticated', 'INSERT', c
from unnest(array['id', 'sale_line_id', 'quantity', 'reason', 'refund_method', 'cashier_id', 'device_time']) c;
insert into m_grants
select 'shifts', 'authenticated', 'INSERT', c
from unnest(array['id', 'opened_at', 'opening_float']) c;

-- Every policy is `to authenticated`; none for anon or public.
create temp table m_policies (tbl text, name text, cmd text);
insert into m_policies values
  ('profiles', 'profiles_select_own', 'SELECT'), ('profiles', 'profiles_select_admin', 'SELECT'),
  ('items', 'items_select_admin', 'SELECT'), ('items', 'items_select_buyer', 'SELECT'),
  ('items', 'items_select_cashier', 'SELECT'), ('items', 'items_insert_admin', 'INSERT'),
  ('items', 'items_insert_buyer', 'INSERT'), ('items', 'items_update_admin', 'UPDATE'),
  ('purchase_submissions', 'purchase_submissions_select_admin', 'SELECT'),
  ('purchase_submissions', 'purchase_submissions_select_own', 'SELECT'),
  ('purchase_submissions', 'purchase_submissions_insert_buyer', 'INSERT'),
  ('inventory_batches', 'inventory_batches_select_admin', 'SELECT'),
  ('sale_line_allocations', 'sale_line_allocations_select_admin', 'SELECT'),
  ('sale_line_shortfalls', 'sale_line_shortfalls_select_admin', 'SELECT'),
  ('flags', 'flags_select_admin', 'SELECT'),
  ('stock_adjustments', 'stock_adjustments_select_admin', 'SELECT'),
  ('audit_log', 'audit_log_select_admin', 'SELECT'),
  ('device_tokens', 'device_tokens_select_admin', 'SELECT'),
  ('refund_allocations', 'refund_allocations_select_admin', 'SELECT'),
  ('sales', 'sales_select_admin', 'SELECT'), ('sales', 'sales_select_own', 'SELECT'),
  ('sales', 'sales_insert_cashier', 'INSERT'),
  ('sale_lines', 'sale_lines_select_admin', 'SELECT'), ('sale_lines', 'sale_lines_select_own', 'SELECT'),
  ('sale_lines', 'sale_lines_insert_cashier', 'INSERT'),
  ('refunds', 'refunds_select_admin', 'SELECT'), ('refunds', 'refunds_select_own', 'SELECT'),
  ('refunds', 'refunds_insert_admin', 'INSERT'), ('refunds', 'refunds_insert_cashier', 'INSERT'),
  ('shifts', 'shifts_insert_cashier', 'INSERT');

-- ======================================================================================
-- A. Mechanism and B. catalog checks
-- ======================================================================================

-- RLS on for every table, off for none, and the check can fail.
select is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity $$,
  'RLS is on for all 20 tables');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p')), 20, 'there are exactly 20 tables');
alter table public.items disable row level security;
select is((select string_agg(c.relname::text, ',') from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity),
  'items', 'the RLS check returns items when RLS is disabled on items');
alter table public.items enable row level security;
select is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and c.relforcerowsecurity $$,
  'FORCE ROW LEVEL SECURITY is set on no table');

-- Objects covered, in both directions.
select is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
    and c.relname not in (select name from pg_temp.m_rels) $$,
  'every table and view in public is in the matrix');
select is_empty($$ select m.name from pg_temp.m_rels m
  where not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = m.name and c.relkind in ('r','p','v','m','f')
      and c.relkind = (case m.kind when 'r' then c.relkind else 'v' end)) $$,
  'every table and view in the matrix exists in public');
select is_empty($$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f','p','a','w')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
      and d.objid = p.oid and d.deptype = 'e')
    and p.proname not in (select name from pg_temp.m_funcs) $$,
  'every function in public is in the matrix');
select is_empty($$ select m.name from pg_temp.m_funcs m
  where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = m.name and p.prokind in ('f','p','a','w')) $$,
  'every function in the matrix exists in public');

-- Privileges are exact (table level, column level and sequences) for anon, public and authenticated.
create temp view actual_grants as
select c.relname::text as obj,
  case when a.grantee = 0 then 'public' else r.rolname::text end as grantee,
  a.privilege_type::text as priv, null::text as col
from pg_class c join pg_namespace n on n.oid = c.relnamespace
cross join lateral aclexplode(c.relacl) a
left join pg_roles r on r.oid = a.grantee
where n.nspname = 'public' and c.relkind in ('r','p','v','m','f','S')
  and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))
union all
select c.relname::text, case when a.grantee = 0 then 'public' else r.rolname::text end,
  a.privilege_type::text, at.attname::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
join pg_attribute at on at.attrelid = c.oid and at.attnum > 0 and not at.attisdropped
cross join lateral aclexplode(at.attacl) a
left join pg_roles r on r.oid = a.grantee
where n.nspname = 'public' and c.relkind in ('r','p','v','m','f','S')
  and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'));
select is_empty($$ select * from pg_temp.actual_grants except select * from pg_temp.m_grants $$,
  'no privilege exists for anon, public or authenticated that the matrix does not grant');
select is_empty($$ select * from pg_temp.m_grants except select * from pg_temp.actual_grants $$,
  'every privilege the matrix grants exists');
select is_empty($$ select * from pg_temp.actual_grants where grantee in ('anon', 'public') $$,
  'anon and public hold no privilege on any table, view or sequence');
select is_empty($$ select * from pg_temp.actual_grants
  where priv in ('DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER') $$,
  'no DELETE, TRUNCATE, REFERENCES or TRIGGER is granted anywhere');
select is_empty($$ select * from pg_temp.actual_grants
  where priv = 'UPDATE' and not (obj = 'items' and col is not null) $$,
  'UPDATE is granted only on columns of items');
select is_empty($$ select unnest(array['anon', 'authenticated']) as role, p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  join pg_temp.m_funcs m on m.name = p.proname
  where n.nspname = 'public'
    and has_function_privilege('anon', p.oid, 'execute') <> m.anon_exec $$,
  'execute for anon equals the function matrix');
select is_empty($$ select p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  join pg_temp.m_funcs m on m.name = p.proname
  where n.nspname = 'public'
    and has_function_privilege('authenticated', p.oid, 'execute') <> m.auth_exec $$,
  'execute for authenticated equals the function matrix');
select is_empty($$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where n.nspname = 'public' and a.grantee = 0 $$,
  'PUBLIC holds execute on no function in public');

-- Policies are exact: nothing for public or anon, no leftover using (true).
select is_empty($$ select tablename::text, policyname::text, cmd::text from pg_policies
  where schemaname = 'public' and roles = array['authenticated']::name[]
  except select tbl, name, cmd from pg_temp.m_policies $$,
  'no policy exists that the matrix does not define');
select is_empty($$ select tbl, name, cmd from pg_temp.m_policies
  except select tablename::text, policyname::text, cmd::text from pg_policies
  where schemaname = 'public' and roles = array['authenticated']::name[] $$,
  'every policy the matrix defines exists, to authenticated only');
select is_empty($$ select policyname from pg_policies where schemaname = 'public'
  and roles <> array['authenticated']::name[] $$,
  'no policy is for anon or public');
select is_empty($$ select policyname from pg_policies where schemaname = 'public'
  and policyname !~ ('^' || tablename || '_(select|insert|update)_[a-z]+$')
  or (schemaname = 'public' and policyname !~ ('_' || lower(cmd) || '_')) $$,
  'policy names are <table>_<operation>_<who>');
-- auth.uid() and current_app_role() are wrapped in a select in every policy.
select is_empty($$ select policyname from pg_policies where schemaname = 'public'
  and (coalesce(qual, '') || coalesce(with_check, '')) ~ 'auth\.uid\(\)'
  and (length(coalesce(qual, '') || coalesce(with_check, ''))
    - length(replace(coalesce(qual, '') || coalesce(with_check, ''), 'auth.uid()', '')))
    <> (length(coalesce(qual, '') || coalesce(with_check, ''))
    - length(replace(coalesce(qual, '') || coalesce(with_check, ''), 'SELECT auth.uid() AS uid', '')))
      / length('SELECT auth.uid() AS uid') * length('auth.uid()') $$,
  'auth.uid() appears only inside (select auth.uid()) in every policy');
select is_empty($$ select policyname from pg_policies where schemaname = 'public'
  and (length(coalesce(qual, '') || coalesce(with_check, ''))
    - length(replace(coalesce(qual, '') || coalesce(with_check, ''), 'current_app_role()', '')))
    <> (length(coalesce(qual, '') || coalesce(with_check, ''))
    - length(replace(coalesce(qual, '') || coalesce(with_check, ''), 'SELECT current_app_role() AS current_app_role', '')))
      / length('SELECT current_app_role() AS current_app_role') * length('current_app_role()') $$,
  'current_app_role() appears only inside (select current_app_role()) in every policy');
select is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v'
    and not (coalesce(c.reloptions, '{}') && array['security_barrier=true', 'security_invoker=true']) $$,
  'every view has security_barrier or security_invoker set');
select is_empty($$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not coalesce(p.proconfig @> array['search_path=""'], false) $$,
  'every security definer function in public has search_path set to empty');
select is_empty($$ select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'items'
    and column_name ~ 'cost|price|margin|profit' $$,
  'items has no cost, price, margin or profit column');
select is_empty($$ select column_name from information_schema.columns
  where table_schema = 'public' and table_name = 'item_price_state'
    and column_name ~ 'cost|quantity|stock$|batch|threshold|target|margin|profit' $$,
  'item_price_state has no cost, quantity, stock, batch, threshold, target, margin or profit column');

-- ======================================================================================
-- C and D. One assertion per matrix cell
-- ======================================================================================
select is(pg_temp.run(c.principal, c.sql), c.expected,
  format('%s %s as %s [%s]', c.obj, c.op, c.principal, pg_temp.legend(c.tok, c.total)))
from cells c
order by c.sid, c.principal;

-- REFERENCES and TRIGGER on all 19 tables: none for anon and authenticated.
select is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and (has_table_privilege('anon', c.oid, 'references') or has_table_privilege('anon', c.oid, 'trigger')
      or has_table_privilege('authenticated', c.oid, 'references')
      or has_table_privilege('authenticated', c.oid, 'trigger')) $$,
  'REFERENCES and TRIGGER are P for anon and authenticated on all 19 tables');

-- ======================================================================================
-- E and F. Awkward cases
-- ======================================================================================

-- Spoofed owner id. buyer_id, cashier_id are overwritten by the existing triggers before the
-- policy check; items has no trigger, so the policy rejects.
select is(pg_temp.run('buyer_a', $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at) values ('20000000-0000-0000-0000-00000000f001', 'melchior', '10000000-0000-0000-0000-000000000001', 1, 1, '00000000-0000-0000-0000-0000000000b2', now())$q$, true),
  'ok:1', 'Buyer A inserts a submission naming Buyer B: no error');
select is((select buyer_id::text from public.purchase_submissions where id = '20000000-0000-0000-0000-00000000f001'),
  '00000000-0000-0000-0000-0000000000b1', 'the stored submission belongs to Buyer A [own]');
select is((select count(*)::int from public.purchase_submissions where buyer_id = '00000000-0000-0000-0000-0000000000b2'), 1,
  'Buyer B gains no submission (still only the seeded one)');
select is(pg_temp.run('cashier_a', $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000c2', '51000000-0000-0000-0000-0000000000c1', '2026-11-14 10:00:00+00', 'cash')$q$, true),
  'ok:1', 'Cashier A inserts a sale naming Cashier B: no error');
select is((select cashier_id::text from public.sales where id = 'a1000000-0000-0000-0000-00000000f001'),
  '00000000-0000-0000-0000-0000000000c1', 'the stored sale belongs to Cashier A [own]');
select is(pg_temp.run('cashier_a', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values ('e1000000-0000-0000-0000-00000000f001', 'b1000000-0000-0000-0000-0000000000c1', 1, 'spoof', 'cash', '00000000-0000-0000-0000-0000000000c2', '2026-11-14 10:00:00+00')$q$, true),
  'ok:1', 'Cashier A inserts a refund naming Cashier B: no error');
select is((select cashier_id::text from public.refunds where id = 'e1000000-0000-0000-0000-00000000f001'),
  '00000000-0000-0000-0000-0000000000c1', 'the stored refund belongs to Cashier A [own]');
select is(pg_temp.run('buyer_a', $q$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'x', '1', '00000000-0000-0000-0000-0000000000b2')$q$),
  pg_temp.expand('RLS', 'items'), 'a Buyer inserting an item with created_by = another user gets RLS');
select is(pg_temp.run('buyer_a', $q$insert into public.items (id, name, unit, created_by) values (gen_random_uuid(), 'x', '1', null)$q$),
  pg_temp.expand('RLS', 'items'), 'a Buyer inserting an item with created_by null gets RLS');
select is(pg_temp.run('buyer_a', $q$insert into public.items (id, name, unit, created_by, target_stock, reorder_threshold) values (gen_random_uuid(), 'x', '1', '00000000-0000-0000-0000-0000000000b1', 5, 1)$q$),
  pg_temp.expand('RLS', 'items'), 'a Buyer inserting an item with thresholds above 0 gets RLS');
select is(pg_temp.run('buyer_a', $q$insert into public.items (id, name, unit, created_by, active) values (gen_random_uuid(), 'x', '1', '00000000-0000-0000-0000-0000000000b1', false)$q$),
  pg_temp.expand('RLS', 'items'), 'a Buyer inserting an inactive item gets RLS');
select is(pg_temp.run('cashier_a', $q$insert into public.shifts (id, cashier_id, opened_at, opening_float) values (gen_random_uuid(), '00000000-0000-0000-0000-0000000000c2', now(), 0)$q$),
  pg_temp.expand('P', 'shifts'), 'a Cashier cannot name cashier_id on shifts [P]');

-- Re-send is idempotent under RLS.
select is(pg_temp.run('cashier_a', $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', '51000000-0000-0000-0000-0000000000c1', now(), 'cash') on conflict (id) do nothing$q$, true),
  'ok:0', 'owner re-sends a sale: no error, no row');
select is(pg_temp.run('cashier_a', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b1000000-0000-0000-0000-0000000000c1', 'a1000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001', 2, 150) on conflict (id) do nothing$q$, true),
  'ok:0', 'owner re-sends a sale line: no error, no row');
select is(pg_temp.run('cashier_a', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values ('e1000000-0000-0000-0000-0000000000c1', 'b1000000-0000-0000-0000-0000000000c1', 1, 'wrong item', 'cash', '00000000-0000-0000-0000-0000000000c1', now()) on conflict (id) do nothing$q$, true),
  'ok:0', 'owner re-sends a refund: no error, no row');
-- A Cashier has no select on shifts, and `on conflict (id)` needs select on the conflict
-- target column, so only `on conflict do nothing` (no target) works for shifts.
select is(pg_temp.run('cashier_a', $q$insert into public.shifts (id, opened_at, opening_float) values ('51000000-0000-0000-0000-0000000000c1', now(), 0) on conflict do nothing$q$, true),
  'ok:0', 'owner re-sends a shift with on conflict do nothing: no error, no row');
select is(pg_temp.run('cashier_a', $q$insert into public.shifts (id, opened_at, opening_float) values ('51000000-0000-0000-0000-0000000000c1', now(), 0) on conflict (id) do nothing$q$),
  'ERR:42501:permission denied for table shifts', 'on conflict (id) on shifts needs select on id, which a Cashier never has [P]');
select is(pg_temp.run('buyer_a', $q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at) values ('20000000-0000-0000-0000-0000000000b1', 'melchior', '10000000-0000-0000-0000-000000000001', 1, 1, '00000000-0000-0000-0000-0000000000b1', now()) on conflict (id) do nothing$q$, true),
  'ok:0', 'owner re-sends a submission: no error, no row');
create temp table before_resend as
  select md5(to_jsonb(s)::text) as h from public.sales s where s.id = 'a1000000-0000-0000-0000-0000000000c1';
select is(pg_temp.run('cashier_b', $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2', '51000000-0000-0000-0000-0000000000c2', now(), 'card') on conflict (id) do nothing$q$, true),
  'ok:0', 'another cashier re-sends the id of Cashier A''s sale: no error, nothing inserted');
select is((select md5(to_jsonb(s)::text) from public.sales s where s.id = 'a1000000-0000-0000-0000-0000000000c1'),
  (select h from before_resend), 'Cashier A''s sale is unchanged');
select is(pg_temp.run('cashier_b', 'select * from public.sales where id = ''a1000000-0000-0000-0000-0000000000c1'''),
  'ok:0', 'Cashier B still cannot read Cashier A''s sale [0 rows]');
select is(pg_temp.run('cashier_b', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b1000000-0000-0000-0000-0000000000c1', 'a1000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001', 2, 150) on conflict (id) do nothing$q$),
  pg_temp.expand('RLS', 'sale_lines'), 'another cashier re-sending Cashier A''s sale line gets 42501, never silently ignored [RLS]');
select is(pg_temp.run('cashier_b', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (gen_random_uuid(), 'a1000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001', 1, 150)$q$),
  pg_temp.expand('RLS', 'sale_lines'), 'a new line on Cashier A''s sale gets 42501 [RLS]');

-- Policies do not rely on a trigger. Chosen: sale_lines_before_insert stays as it is
-- (invoker). With `sales` readable only for own rows it finds no sale for another cashier,
-- so the sale_lines policy is what rejects (message above). An Admin can read the sale, so
-- for an Admin the trigger still fires first.
select is(pg_temp.run('admin', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (gen_random_uuid(), 'a1000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001', 1, 150)$q$),
  'ERR:42501:sale belongs to another cashier', 'an Admin adding a line to a cashier''s sale is stopped by the trigger [42501]');
select is(pg_temp.run('buyer_a', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values (gen_random_uuid(), 'a1000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-000000000001', 1, 150)$q$),
  pg_temp.expand('RLS', 'sale_lines'), 'a Buyer adding a line to a cashier''s sale is stopped by the policy [RLS]');

-- Refunds: an Admin may refund any line; a Cashier only their own (the #14 trigger fires first).
select is(pg_temp.run('admin', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), 'b1000000-0000-0000-0000-0000000000c2', 1, 'admin refund', 'cash', '00000000-0000-0000-0000-0000000000a1', now())$q$),
  'ok:1', 'an Admin can refund a line of any cashier [allowed]');
select is(pg_temp.run('cashier_b', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), 'b1000000-0000-0000-0000-0000000000c1', 1, 'x', 'cash', '00000000-0000-0000-0000-0000000000c2', now())$q$),
  'ERR:42501:only the cashier of the sale or an admin can refund a line', 'Cashier B cannot refund Cashier A''s line: the #14 trigger fires before the RLS check [42501]');

-- Trigger-created rows are not blocked by missing grants. Cashier A has no privilege on
-- allocations, shortfalls, flags, batches or refund_allocations, yet inserting a line and a
-- refund creates all of them; Admin reads them, the Cashier reads 0 rows.
create temp table b1_before as
  select quantity_remaining as q from public.inventory_batches where id = '30000000-0000-0000-0000-000000000001';
select is(pg_temp.run('cashier_a', $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1000000-0000-0000-0000-00000000f101', '00000000-0000-0000-0000-0000000000c1', '51000000-0000-0000-0000-0000000000c1', '2026-11-14 10:00:00+00', 'cash')$q$, true),
  'ok:1', 'Cashier A inserts a sale');
select is(pg_temp.run('cashier_a', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b1000000-0000-0000-0000-00000000f101', 'a1000000-0000-0000-0000-00000000f101', '10000000-0000-0000-0000-000000000001', 1, 100)$q$, true),
  'ok:1', 'Cashier A inserts a line below the batch price');
select is(pg_temp.run('cashier_a', $q$insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price) values ('b1000000-0000-0000-0000-00000000f102', 'a1000000-0000-0000-0000-00000000f101', '10000000-0000-0000-0000-000000000003', 3, 150)$q$, true),
  'ok:1', 'Cashier A inserts a line for an item with no stock');
select is(pg_temp.run('cashier_a', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values ('e1000000-0000-0000-0000-00000000f101', 'b1000000-0000-0000-0000-00000000f102', 1, 'oversold unit', 'cash', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 10:00:00+00')$q$, true),
  'ok:1', 'Cashier A refunds a unit of the oversold line');
select is((select count(*)::int from public.sale_line_allocations where sale_line_id = 'b1000000-0000-0000-0000-00000000f101'), 1,
  'the allocation was created');
select is((select quantity_remaining from public.inventory_batches where id = '30000000-0000-0000-0000-000000000001'),
  (select q from b1_before) - 1, 'the batch quantity changed');
select is((select count(*)::int from public.flags where type = 'price_variance' and reference_id = 'b1000000-0000-0000-0000-00000000f101'), 1,
  'the price_variance flag was created');
select is((select quantity::int from public.sale_line_shortfalls where sale_line_id = 'b1000000-0000-0000-0000-00000000f102'), 3,
  'the shortfall was created');
select is((select count(*)::int from public.flags where type = 'oversell' and reference_id = 'b1000000-0000-0000-0000-00000000f102'), 1,
  'the oversell flag was created');
select is((select count(*)::int from public.refund_allocations where refund_id = 'e1000000-0000-0000-0000-00000000f101'), 1,
  'the refund allocation was created');
select is((select count(*)::int from public.flags where type = 'refund' and reference_id = 'e1000000-0000-0000-0000-00000000f101'), 1,
  'the refund flag was created');
select is(pg_temp.run('admin', $q$select * from public.flags where reference_id in ('b1000000-0000-0000-0000-00000000f101', 'b1000000-0000-0000-0000-00000000f102', 'e1000000-0000-0000-0000-00000000f101')$q$),
  'ok:3', 'Admin reads the three new flags [all]');
select is(pg_temp.run('admin', $q$select * from public.sale_line_allocations where sale_line_id = 'b1000000-0000-0000-0000-00000000f101'$q$),
  'ok:1', 'Admin reads the new allocation [all]');
select is(pg_temp.run('cashier_a', $q$select * from public.flags where reference_id in ('b1000000-0000-0000-0000-00000000f101', 'b1000000-0000-0000-0000-00000000f102', 'e1000000-0000-0000-0000-00000000f101')$q$),
  'ok:0', 'the Cashier reads 0 rows of those flags [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.sale_line_allocations'), 'ok:0', 'the Cashier reads 0 rows of allocations [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.sale_line_shortfalls'), 'ok:0', 'the Cashier reads 0 rows of shortfalls [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.refund_allocations'), 'ok:0', 'the Cashier reads 0 rows of refund_allocations [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.inventory_batches'), 'ok:0', 'the Cashier reads 0 rows of inventory_batches [0 rows]');

-- Blind count. Cashier A never reads expected_cash, cash_variance or the totals.
select is(pg_temp.run('cashier_a', 'select expected_cash from public.shifts'), pg_temp.expand('P', 'shifts'),
  'Cashier A: select expected_cash from shifts [P]');
select is(pg_temp.run('cashier_a', 'select * from public.shifts'), pg_temp.expand('P', 'shifts'),
  'Cashier A: select * from shifts [P]');
select is(pg_temp.run('cashier_a', 'select expected_cash from public.my_shifts'),
  'ERR:42703:column "expected_cash" does not exist', 'Cashier A: select expected_cash from my_shifts [42703]');
select is((select string_agg(attname::text, ',' order by attnum) from pg_attribute
  where attrelid = 'public.my_shifts'::regclass and attnum > 0 and not attisdropped),
  'id,opened_at,opening_float,closed_at,counted_cash,created_at', 'my_shifts returns exactly the six columns');
select is(pg_temp.run('cashier_a', $q$select * from public.flags where type = 'cash_variance'$q$), 'ok:0',
  'Cashier A reads 0 rows from flags although an open cash_variance flag exists on their shift [0 rows]');
select is((select string_agg(attname::text, ',' order by attnum) from pg_attribute
  where attrelid = 'public.item_prices'::regclass and attnum > 0 and not attisdropped),
  'id,name,barcode,unit,current_price,stock_state', 'item_prices returns exactly the six columns');
select is((select string_agg(attname::text, ',' order by attnum) from pg_attribute
  where attrelid = 'public.admin_low_stock'::regclass and attnum > 0 and not attisdropped),
  'id,name,unit,total_stock,reorder_threshold', 'admin_low_stock returns exactly the five columns');
select is((select string_agg(attname::text, ',' order by attnum) from pg_attribute
  where attrelid = 'public.admin_shopping_list'::regclass and attnum > 0 and not attisdropped),
  'id,name,unit,total_stock,target_stock,quantity_needed', 'admin_shopping_list returns exactly the six columns');
select is(pg_temp.run('cashier_a', 'select cost_price from public.item_prices'),
  'ERR:42703:column "cost_price" does not exist', 'Cashier A: select cost_price from item_prices [42703]');
select is(pg_temp.run('buyer_a', 'select cost_price from public.item_prices'),
  'ERR:42703:column "cost_price" does not exist', 'Buyer A: select cost_price from item_prices [42703]');
select is(pg_temp.run('admin', $q$select * from public.admin_low_stock where name = 'Sardines' and total_stock = 0 and reorder_threshold = 10$q$),
  'ok:1', 'Admin sees Sardines in admin_low_stock [all]');
select is(pg_temp.run('admin', $q$select * from public.admin_shopping_list where name = 'Sardines' and quantity_needed = 20$q$),
  'ok:1', 'Admin sees Sardines in admin_shopping_list [all]');
select is(pg_temp.run('cashier_a', 'select * from public.admin_shifts'), 'ok:0', 'Cashier A reads 0 rows from admin_shifts [0 rows]');
select is(pg_temp.run('admin', $q$select * from public.admin_shifts where cash_variance = -200 and expected_cash = 1000 and card_total = 0 and mobile_money_total = 0$q$),
  'ok:1', 'Admin sees the variance and the totals in admin_shifts [all]');
select is(pg_temp.run('admin', $q$select * from public.flags where type = 'cash_variance' and status = 'open' and reference_id = '51000000-0000-0000-0000-0000000000c1'$q$),
  'ok:1', 'Admin sees the open cash_variance flag [all]');

-- Costs and prices are hidden.
select is(pg_temp.run('buyer_a', 'select cost_price, selling_price from public.inventory_batches'), 'ok:0', 'Buyer reads 0 rows of batch costs and prices [0 rows]');
select is(pg_temp.run('cashier_a', 'select cost_price, selling_price from public.inventory_batches'), 'ok:0', 'Cashier reads 0 rows of batch costs and prices [0 rows]');
select is(pg_temp.run('buyer_a', 'select unit_cost, unit_price_expected from public.sale_line_allocations'), 'ok:0', 'Buyer reads 0 rows of allocation costs and prices [0 rows]');
select is(pg_temp.run('cashier_a', 'select unit_cost, unit_price_expected from public.sale_line_allocations'), 'ok:0', 'Cashier reads 0 rows of allocation costs and prices [0 rows]');
select is(pg_temp.run('cashier_a', 'select unit_cost, total_paid from public.purchase_submissions'), 'ok:0', 'Cashier reads 0 rows of submission costs [0 rows]');
select is(pg_temp.run('buyer_a', 'select unit_cost from public.purchase_submissions'), 'ok:2', 'Buyer sees unit_cost on their own submissions only [own]');
select is(pg_temp.run('buyer_a', $q$select unit_cost from public.purchase_submissions where buyer_id <> '00000000-0000-0000-0000-0000000000b1'$q$), 'ok:0', 'Buyer sees no unit_cost of another buyer [0 rows]');
select is(pg_temp.run('buyer_a', 'select details from public.flags'), 'ok:0', 'Buyer cannot read flags.details [0 rows]');
select is(pg_temp.run('cashier_a', 'select details from public.flags'), 'ok:0', 'Cashier cannot read flags.details [0 rows]');

-- Inactive keeps nothing. An inactive Cashier who owns a sale, a line, a refund and a shift.
select is(pg_temp.run('inactive_cashier', 'select * from public.sales'), 'ok:0', 'inactive Cashier reads 0 rows of sales [0 rows]');
select is(pg_temp.run('inactive_cashier', 'select * from public.sale_lines'), 'ok:0', 'inactive Cashier reads 0 rows of sale_lines [0 rows]');
select is(pg_temp.run('inactive_cashier', 'select * from public.refunds'), 'ok:0', 'inactive Cashier reads 0 rows of refunds [0 rows]');
select is(pg_temp.run('inactive_cashier', 'select * from public.my_shifts'), 'ok:0', 'inactive Cashier reads 0 rows of my_shifts [0 rows]');
select is(pg_temp.run('inactive_cashier', $q$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values (gen_random_uuid(), {u}, {shift}, '2026-11-14 10:00:00+00', 'cash')$q$),
  pg_temp.expand('RLS', 'sales'), 'inactive Cashier cannot insert a sale [RLS]');
update public.profiles set active = true where id = '00000000-0000-0000-0000-0000000000c3';
select is(pg_temp.run('inactive_cashier', 'select * from public.sales'), 'ok:1', 'reactivated, the same user reads their sale again [own]');
select is(pg_temp.run('inactive_cashier', 'select * from public.sale_lines'), 'ok:1', 'reactivated, the same user reads their sale line again [own]');
select is(pg_temp.run('inactive_cashier', 'select * from public.refunds'), 'ok:1', 'reactivated, the same user reads their refund again [own]');
select is(pg_temp.run('inactive_cashier', 'select * from public.my_shifts'), 'ok:1', 'reactivated, the same user reads their shift again [own]');
update public.profiles set active = false where id = '00000000-0000-0000-0000-0000000000c3';
-- A Cashier whose role changes to Buyer reads nothing of the cashier tables.
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000c1';
select is(pg_temp.run('cashier_a', 'select * from public.sales'), 'ok:0', 'a Cashier changed to Buyer reads 0 rows of sales [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.sale_lines'), 'ok:0', 'a Cashier changed to Buyer reads 0 rows of sale_lines [0 rows]');
select is(pg_temp.run('cashier_a', 'select * from public.refunds'), 'ok:0', 'a Cashier changed to Buyer reads 0 rows of refunds [0 rows]');
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
-- A user whose profile row is deleted (token still valid), and claims with no sub, are
-- covered by the principals no_profile and no_sub in every cell above (0 rows or RLS).
select is(pg_temp.run('no_profile', 'select * from public.items'), 'ok:0', 'a user with a deleted profile reads 0 rows of items [0 rows]');

-- Constraints still win after policies pass.
select is(pg_temp.run('cashier_a', $q$insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time) values (gen_random_uuid(), 'b1000000-0000-0000-0000-0000000000c1', 5, 'too many', 'cash', {u}, '2026-11-14 10:00:00+00')$q$),
  'ERR:23514:refund exceeds the quantity still refundable', 'Cashier refund over the refundable quantity keeps 23514');
select is(pg_temp.run('cashier_a', $q$do $d$ begin
    insert into public.shifts (id, opened_at, opening_float) values (gen_random_uuid(), now(), 0);
    insert into public.shifts (id, opened_at, opening_float) values (gen_random_uuid(), now(), 0);
  end $d$$q$),
  'ERR:23505:duplicate key value violates unique constraint "shifts_one_open_per_cashier"', 'a second open shift for one Cashier keeps 23505');
select is(pg_temp.run('buyer_a', $q$insert into public.items (id, name, barcode, unit, created_by) values (gen_random_uuid(), 'Dup', 'BC-3', '1 pc', {u})$q$),
  'ERR:23505:duplicate key value violates unique constraint "items_barcode_key"', 'a Buyer item with a duplicate barcode keeps 23505');
select is(pg_temp.run('admin', $q$update public.items set target_stock = 1 where id = '10000000-0000-0000-0000-000000000001'$q$),
  'ERR:23514:new row for relation "items" violates check constraint "items_target_stock_at_least_threshold"',
  'an Admin item update with target_stock below reorder_threshold keeps 23514');

-- Existing function behaviour is unchanged for every principal: see the function rows of the
-- matrix above (approve_submission, reject_submission, resolve_flag, close_shift and
-- recalculate_shift for every principal, service_role included).

-- Append-only backstop still works if grants widen. Inside the transaction, grant update
-- and delete and add a using (true) policy: Admin still gets 23000 and no row changes.
create function pg_temp.h(t text) returns text language plpgsql as $f$
declare r text;
begin
  execute format('select md5(coalesce(string_agg(to_jsonb(x)::text, ''|'' order by to_jsonb(x)::text), '''')) from public.%I x', t) into r;
  return r;
end $f$;
create temp table hash_before as
select t, pg_temp.h(t) as h
from unnest(array['sales', 'sale_lines', 'sale_line_allocations', 'sale_line_shortfalls',
  'refunds', 'refund_allocations', 'flags', 'shifts', 'stock_adjustments', 'audit_log']) t;
grant update, delete on public.sales, public.sale_lines, public.sale_line_allocations,
  public.sale_line_shortfalls, public.refunds, public.refund_allocations, public.flags,
  public.shifts, public.stock_adjustments, public.audit_log to authenticated;
create policy tmp_all_sales on public.sales for all to authenticated using (true) with check (true);
create policy tmp_all_sale_lines on public.sale_lines for all to authenticated using (true) with check (true);
create policy tmp_all_allocations on public.sale_line_allocations for all to authenticated using (true) with check (true);
create policy tmp_all_shortfalls on public.sale_line_shortfalls for all to authenticated using (true) with check (true);
create policy tmp_all_refunds on public.refunds for all to authenticated using (true) with check (true);
create policy tmp_all_refund_allocations on public.refund_allocations for all to authenticated using (true) with check (true);
create policy tmp_all_flags on public.flags for all to authenticated using (true) with check (true);
create policy tmp_all_shifts on public.shifts for all to authenticated using (true) with check (true);
create policy tmp_all_stock_adjustments on public.stock_adjustments for all to authenticated using (true) with check (true);
create policy tmp_all_audit_log on public.audit_log for all to authenticated using (true) with check (true);
select is(pg_temp.run('admin', t.sql), 'ERR:23000:' || t.tbl || ' is append-only',
  format('with widened grants Admin %s on %s still fails [23000]', t.op, t.tbl))
from (values
  ('sales', 'update', $q$update public.sales set payment_method = 'card'$q$),
  ('sales', 'delete', 'delete from public.sales'),
  ('sale_lines', 'update', 'update public.sale_lines set quantity = 5'),
  ('sale_lines', 'delete', 'delete from public.sale_lines'),
  ('sale_line_allocations', 'update', 'update public.sale_line_allocations set quantity = 5'),
  ('sale_line_allocations', 'delete', 'delete from public.sale_line_allocations'),
  ('sale_line_shortfalls', 'update', 'update public.sale_line_shortfalls set quantity = 5'),
  ('sale_line_shortfalls', 'delete', 'delete from public.sale_line_shortfalls'),
  ('refunds', 'update', 'update public.refunds set quantity = 5'),
  ('refunds', 'delete', 'delete from public.refunds'),
  ('refund_allocations', 'update', 'update public.refund_allocations set quantity = 5'),
  ('refund_allocations', 'delete', 'delete from public.refund_allocations'),
  ('flags', 'delete', 'delete from public.flags'),
  ('shifts', 'delete', 'delete from public.shifts'),
  ('stock_adjustments', 'update', 'update public.stock_adjustments set quantity_change = -2'),
  ('stock_adjustments', 'delete', 'delete from public.stock_adjustments'),
  ('audit_log', 'update', 'update public.audit_log set id = id'),
  ('audit_log', 'delete', 'delete from public.audit_log')) as t(tbl, op, sql);
revoke update, delete on public.sales, public.sale_lines, public.sale_line_allocations,
  public.sale_line_shortfalls, public.refunds, public.refund_allocations, public.flags,
  public.shifts, public.stock_adjustments, public.audit_log from authenticated;
drop policy tmp_all_sales on public.sales;
drop policy tmp_all_sale_lines on public.sale_lines;
drop policy tmp_all_allocations on public.sale_line_allocations;
drop policy tmp_all_shortfalls on public.sale_line_shortfalls;
drop policy tmp_all_refunds on public.refunds;
drop policy tmp_all_refund_allocations on public.refund_allocations;
drop policy tmp_all_flags on public.flags;
drop policy tmp_all_shifts on public.shifts;
drop policy tmp_all_stock_adjustments on public.stock_adjustments;
drop policy tmp_all_audit_log on public.audit_log;
select is_empty($$ select b.t from pg_temp.hash_before b where pg_temp.h(b.t) <> b.h $$,
  'no row of the append-only tables changed (hash before equals hash after)');

-- Objects created later start closed: a throwaway table, sequence and function created as
-- postgres give anon and authenticated no privilege (default privileges, see the migration).
create table public.zz_throwaway (id int);
create sequence public.zz_throwaway_seq;
create function public.zz_throwaway_fn() returns int language sql as 'select 1';
select is_empty($$ select r, p from unnest(array['anon', 'authenticated']) r,
  unnest(array['select','insert','update','delete','truncate','references','trigger']) p
  where has_table_privilege(r, 'public.zz_throwaway', p) $$,
  'a new table gives anon and authenticated no privilege');
select is_empty($$ select r, p from unnest(array['anon', 'authenticated']) r,
  unnest(array['select','usage','update']) p
  where has_sequence_privilege(r, 'public.zz_throwaway_seq', p) $$,
  'a new sequence gives anon and authenticated no privilege');
select is_empty($$ select r from unnest(array['anon', 'authenticated']) r
  where has_function_privilege(r, 'public.zz_throwaway_fn()', 'execute') $$,
  'a new function is not executable by anon or authenticated');
select is_empty($$ select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.proname = 'zz_throwaway_fn' and a.grantee = 0 $$,
  'a new function is not executable by PUBLIC');

select * from finish();
rollback;
