begin;
select plan(248);

-- Stock adjustments (issue #172): the append-only stock_adjustments table, the shared status
-- helper inventory_batches_set_active and the Admin function adjust_stock. `supabase test db`
-- runs on the seeded database, so this file creates its own users, items and batches (ids
-- ending in 0172), asserts only on them (never on whole-table counts) and does not touch the
-- seed rows. Fixtures are written as the postgres superuser; callers are simulated with
-- pg_temp.adj / pg_temp.run, which set the role and the JWT claims like the matrix does.

-- Fixtures: users (profiles are created by the trigger).
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin2@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'inactive-cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a3';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier', active = false where id = '00000000-0000-0000-0000-0000000000c3';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('service_role', 'service_role', '{"role":"service_role"}'),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('inactive_admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}'),
  ('admin2', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  ('inactive_cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}'),
  ('no_role', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}'),
  ('no_profile', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}'),
  ('no_sub', 'authenticated', '{"role":"authenticated"}'),
  ('anon', 'anon', '{"role":"anon"}');

-- Helpers (temporary, postgres only).
create function pg_temp.item(n int) returns uuid language sql as $$
  select ('10000000-0000-0172-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(n int, k int) returns uuid language sql as $$
  select ('30000000-0000-0172-' || lpad(k::text, 4, '0') || '-' || lpad(n::text, 12, '0'))::uuid $$;
-- Item n with batches given as 'remaining:status[:u]' in FIFO order (u = never approved).
-- Purchased is 10 for every batch unless given; the selling price of batch k is 450 + 50 k
-- (500, 550, 600), approved on day k of 2026-01.
create function pg_temp.mk(n int, spec text, thr numeric default 0, act boolean default true,
  purchased numeric default 10) returns void language plpgsql as $$
declare e text; k int := 0; p text[];
begin
  insert into public.items (id, name, unit, reorder_threshold, target_stock, active)
  values (pg_temp.item(n), 'S172-' || lpad(n::text, 3, '0'), 'tin', thr, 1000, act);
  foreach e in array string_to_array(spec, ',') loop
    k := k + 1;
    p := string_to_array(e, ':');
    insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
      quantity_remaining, status, approved_at)
    values (pg_temp.bid(n, k), pg_temp.item(n), 350 + 50 * k, 450 + 50 * k, purchased, p[1]::numeric,
      p[2]::public.batch_status,
      case when p[3] = 'u' then null
        else '2026-01-01 00:00:00+00'::timestamptz + (k - 1) * interval '1 day' end);
  end loop;
end $$;
-- Batches of item n in FIFO order as 'remaining:status,...'.
create function pg_temp.bs(n int) returns text language sql as $$
  select coalesce(string_agg(b.quantity_remaining || ':' || b.status, ',' order by b.approved_at nulls last, b.id), '')
  from public.inventory_batches b where b.item_id = pg_temp.item(n) $$;
create function pg_temp.na(n int) returns bigint language sql as $$
  select count(*) from public.stock_adjustments a join public.inventory_batches b on b.id = a.batch_id
  where b.item_id = pg_temp.item(n) $$;
-- Batches and adjustments of item n, to prove a failing call changed nothing.
create function pg_temp.fx(n int) returns text language sql as $$
  select pg_temp.bs(n) || '|' || pg_temp.na(n) $$;
-- The price/state row of item n as 'price/state'.
create function pg_temp.ps(n int) returns text language sql as $$
  select coalesce((select coalesce(s.current_price::text, 'null') || '/' || s.stock_state
    from public.item_price_state s where s.item_id = pg_temp.item(n)), 'none') $$;
-- Everything of the other items (batches and state rows), as a hash.
create function pg_temp.others(n int) returns text language sql as $$
  select md5(
    coalesce((select string_agg(to_jsonb(b)::text, '|' order by b.id) from public.inventory_batches b
      where b.item_id <> pg_temp.item(n)), '') ||
    coalesce((select string_agg(to_jsonb(s)::text, '|' order by s.item_id) from public.item_price_state s
      where s.item_id <> pg_temp.item(n)), '')) $$;
-- Hash of the whole stock_adjustments table.
create function pg_temp.h() returns text language sql as $$
  select md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by to_jsonb(x)::text), ''))
  from public.stock_adjustments x $$;

create temp table lastres (r text);
-- Calls adjust_stock as principal p; every argument is text (unknown-typed literals, so a
-- bad enum text fails the way a client call does). Returns 'ok:<id>' or 'ERR:<state>:<msg>'.
-- Changes made by a successful call stay; a failed call is rolled back to its own savepoint.
create function pg_temp.adj(p text, b text, qc text, cat text, rsn text, aid text default null)
returns text language plpgsql as $f$
declare pc record; res text; v uuid;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute format('select public.adjust_stock(%L, %L, %L, %L, %L)', b, qc, cat, rsn, aid) into v;
    res := 'ok:' || v;
  exception when others then
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  delete from pg_temp.lastres;
  insert into pg_temp.lastres values (res);
  return res;
end $f$;
-- Same, appending ' CHANGED' when the batches or the adjustments of item n differ afterwards.
create function pg_temp.chk(p text, n int, b text, qc text, cat text, rsn text, aid text default null)
returns text language plpgsql as $f$
declare before text := pg_temp.fx(n); res text;
begin
  res := pg_temp.adj(p, b, qc, cat, rsn, aid);
  return res || case when pg_temp.fx(n) = before then '' else ' CHANGED' end;
end $f$;
-- Runs any statement as principal p (rolled back), returns 'ok:<rows>' or 'ERR:<state>:<msg>'.
create function pg_temp.run(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text; n bigint;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt;
    get diagnostics n = row_count;
    res := 'ok:' || n;
    raise exception 'rollback' using errcode = 'ZZ001';
  exception when others then
    if sqlstate <> 'ZZ001' then res := 'ERR:' || sqlstate || ':' || sqlerrm; end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;
-- Direct insert as postgres on a fixture batch (batch 1 of item 90), by the Admin a1.
create function pg_temp.ins(qc text, cat text, rsn text default 'r') returns void language plpgsql as $f$
begin
  insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), qc::numeric, cat::public.stock_adjustment_category, rsn,
    '00000000-0000-0000-0000-0000000000a1');
end $f$;
-- The whole-set comparison of item_price_state.test.sql: the table equals item_prices read
-- as an active Admin (active items) and a literal query (every item). Returns 'ok' or a diff.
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

-- Item 90 holds the batch of the direct inserts. Its one adjustment (a fixture, written as
-- the owner) is the single row of the read tests below.
select pg_temp.mk(90, '10:active');
insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by)
values ('ad172000-0000-0000-0000-000000000001', pg_temp.bid(90, 1), -1, 'damaged', 'fixture',
  '00000000-0000-0000-0000-0000000000a1');
create temp table hash0 as select pg_temp.h() as h;

-- =======================================================================================
-- B. Table
-- =======================================================================================
select has_table('public', 'stock_adjustments', 'stock_adjustments exists');
select is((select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum
  where enumtypid = 'public.stock_adjustment_category'::regtype),
  'damaged,missing,found,other', 'the category enum has exactly damaged, missing, found, other in that order');
select is((select string_agg(column_name || ' ' || data_type || ' ' || is_nullable, ', ' order by ordinal_position)
  from information_schema.columns where table_schema = 'public' and table_name = 'stock_adjustments'),
  'id uuid NO, batch_id uuid NO, quantity_change numeric NO, category USER-DEFINED NO, reason text NO, adjusted_by uuid NO, created_at timestamp with time zone NO',
  'exactly the seven columns in order, with types and nullability');
select col_is_pk('public', 'stock_adjustments', 'id', 'id is the primary key');
select is((select string_agg(column_name || '=' || column_default, ', ' order by column_name)
  from information_schema.columns where table_schema = 'public' and table_name = 'stock_adjustments'
    and column_default is not null),
  'created_at=now(), id=gen_random_uuid()', 'id defaults to gen_random_uuid() and created_at to now()');
select is((select string_agg(confrelid::regclass::text || ':' || confdeltype::text, ',' order by confrelid::regclass::text)
  from pg_constraint where conrelid = 'public.stock_adjustments'::regclass and contype = 'f'),
  'inventory_batches:r,profiles:r', 'batch_id and adjusted_by reference their tables on delete restrict');
select is((select count(*)::int from pg_indexes where schemaname = 'public' and tablename = 'stock_adjustments'
    and indexdef like '%(batch_id, created_at, id)%'), 1, 'there is an index on (batch_id, created_at, id)');

select lives_ok($$select pg_temp.ins('-1', 'damaged')$$, 'direct insert: -1 damaged is accepted');
select lives_ok($$select pg_temp.ins('1', 'found')$$, 'direct insert: 1 found is accepted');
select lives_ok($$select pg_temp.ins('5', 'other')$$, 'direct insert: 5 other is accepted');
select lives_ok($$select pg_temp.ins('-5', 'other')$$, 'direct insert: -5 other is accepted');
select lives_ok($$select pg_temp.ins('9007199254740991', 'found')$$, 'direct insert: the upper bound is accepted');
select lives_ok($$select pg_temp.ins('-9007199254740991', 'missing')$$, 'direct insert: the lower bound is accepted');
select throws_ok($$select pg_temp.ins('0', 'other')$$, '23514', null, 'direct insert: 0 fails 23514');
select throws_ok($$select pg_temp.ins('1.5', 'other')$$, '23514', null, 'direct insert: 1.5 fails 23514');
select throws_ok($$select pg_temp.ins('-1.5', 'other')$$, '23514', null, 'direct insert: -1.5 fails 23514');
select throws_ok($$select pg_temp.ins('9007199254740992', 'other')$$, '23514', null, 'direct insert: the upper bound plus 1 fails 23514');
select throws_ok($$select pg_temp.ins('-9007199254740992', 'other')$$, '23514', null, 'direct insert: the lower bound minus 1 fails 23514');
select throws_ok($$select pg_temp.ins('NaN', 'other')$$, '23514', null, 'direct insert: NaN fails 23514');
select throws_ok($$select pg_temp.ins('-1', 'found')$$, '23514', null, 'direct insert: found with -1 fails 23514');
select throws_ok($$select pg_temp.ins('1', 'damaged')$$, '23514', null, 'direct insert: damaged with 1 fails 23514');
select throws_ok($$select pg_temp.ins('1', 'missing')$$, '23514', null, 'direct insert: missing with 1 fails 23514');
select throws_ok($$select pg_temp.ins('-1', 'other', '')$$, '23514', null, 'direct insert: an empty reason fails 23514');
select throws_ok($$select pg_temp.ins('-1', 'other', '   ')$$, '23514', null, 'direct insert: a blank reason fails 23514');
select throws_ok($$select pg_temp.ins('-1', 'other', E'\t\n')$$, '23514', null, 'direct insert: a tab and newline reason fails 23514');
select throws_ok($$select pg_temp.ins('-1', 'other', repeat('a', 501))$$, '23514', null, 'direct insert: a 501 character reason fails 23514');
select lives_ok($$select pg_temp.ins('-1', 'other', repeat('a', 500))$$, 'direct insert: a 500 character reason is accepted');
select throws_ok($$select pg_temp.ins('-1', 'other', repeat('a', 500) || ' ')$$, '23514', null, 'direct insert: 501 characters ending in a space fails 23514 (the check is on the stored text)');
select lives_ok($$select pg_temp.ins('-1', 'other', '  padded ')$$, 'direct insert: a padded reason is accepted');
select is((select count(*)::int from public.stock_adjustments where reason = '  padded '), 1, 'a direct insert stores the reason as given');

select throws_ok($$insert into public.stock_adjustments (id, batch_id, quantity_change, category, reason, adjusted_by)
  values (null, pg_temp.bid(90, 1), -1, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null id fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (null, -1, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null batch_id fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), null, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null quantity_change fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), -1, null, 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null category fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), -1, 'damaged', null, '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null reason fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), -1, 'damaged', 'r', null)$$, '23502', null, 'a null adjusted_by fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (null, -1, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null batch_id fails 23502 (again, before any foreign key)');
select throws_ok($$insert into public.stock_adjustments (created_at, batch_id, quantity_change, category, reason, adjusted_by)
  values (null, pg_temp.bid(90, 1), -1, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23502', null, 'a null created_at fails 23502');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values ('99999999-0000-0000-0000-000000000099', -1, 'damaged', 'r', '00000000-0000-0000-0000-0000000000a1')$$, '23503', null, 'an unknown batch_id fails 23503');
select throws_ok($$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values (pg_temp.bid(90, 1), -1, 'damaged', 'r', '99999999-0000-0000-0000-000000000099')$$, '23503', null, 'an unknown adjusted_by fails 23503');
select throws_ok($$delete from public.inventory_batches where id = pg_temp.bid(90, 1)$$, '23503', null, 'deleting a batch that has an adjustment fails 23503');
select throws_ok($$delete from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'$$, '23503', null, 'deleting a profile that has an adjustment fails 23503');

-- =======================================================================================
-- C. Append-only
-- =======================================================================================
create temp table hash1 as select pg_temp.h() as h;
select is(pg_temp.run('owner', 'update public.stock_adjustments set quantity_change = 5'), 'ERR:23000:stock_adjustments is append-only', 'postgres: update fails 23000');
select is(pg_temp.run('owner', 'delete from public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'postgres: delete fails 23000');
select is(pg_temp.run('owner', 'truncate public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'postgres: truncate fails 23000');
select is(pg_temp.run('owner', 'truncate public.stock_adjustments cascade'), 'ERR:23000:stock_adjustments is append-only', 'postgres: truncate cascade fails 23000');
select is(pg_temp.run('service_role', 'update public.stock_adjustments set quantity_change = 5'), 'ERR:23000:stock_adjustments is append-only', 'service_role: update fails 23000');
select is(pg_temp.run('service_role', 'delete from public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'service_role: delete fails 23000');
select is(pg_temp.run('service_role', 'truncate public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'service_role: truncate fails 23000');
select is(pg_temp.run('service_role', 'truncate public.stock_adjustments cascade'), 'ERR:23000:stock_adjustments is append-only', 'service_role: truncate cascade fails 23000');
set local session_replication_role = replica;
select is(pg_temp.run('owner', 'update public.stock_adjustments set quantity_change = 5'), 'ERR:23000:stock_adjustments is append-only', 'replica role: update fails 23000');
select is(pg_temp.run('owner', 'delete from public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'replica role: delete fails 23000');
select is(pg_temp.run('owner', 'truncate public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'replica role: truncate fails 23000');
set local session_replication_role = origin;
select is(pg_temp.h(), (select h from hash1), 'no row changed (hash before equals hash after)');

select is(pg_temp.run(p, op), 'ERR:42501:permission denied for table stock_adjustments', p || ': ' || op || ' has no privilege')
from unnest(array['admin', 'buyer', 'cashier', 'inactive_admin', 'no_role', 'anon']) p,
  unnest(array['update public.stock_adjustments set quantity_change = 5', 'delete from public.stock_adjustments',
    'truncate public.stock_adjustments']) op;

-- =======================================================================================
-- D. Access
-- =======================================================================================
select is((select relrowsecurity::text || ':' || relforcerowsecurity::text from pg_class where oid = 'public.stock_adjustments'::regclass),
  'true:false', 'RLS is on and not forced');
select is((select string_agg(policyname || ':' || cmd || ':' || roles::text || ':' || qual, ';') from pg_policies
  where schemaname = 'public' and tablename = 'stock_adjustments'),
  'stock_adjustments_select_admin:SELECT:{authenticated}:(( SELECT current_app_role() AS current_app_role) = ''admin''::app_role)',
  'one policy: select for authenticated, Admin only');
select is((select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type)
  from information_schema.role_table_grants where table_schema = 'public' and table_name = 'stock_adjustments'
    and grantee in ('anon', 'authenticated', 'PUBLIC')), 'authenticated:SELECT', 'authenticated holds select and nothing else; anon and public hold nothing');
select is_empty($$ select r, p from unnest(array['anon', 'authenticated']) r,
  unnest(array['insert','update','delete','truncate','references','trigger']) p
  where has_table_privilege(r, 'public.stock_adjustments', p) $$, 'anon and authenticated hold no write, truncate, references or trigger privilege');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.stock_adjustments'::regclass and not tgisinternal
  and tgname in ('stock_adjustments_append_only', 'stock_adjustments_no_truncate') and tgenabled = 'A'), 2, 'both append-only triggers are enabled always');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.stock_adjustments'::regclass and not tgisinternal and tgenabled <> 'A'), 0, 'every trigger on the table is enabled always');

select is(pg_temp.run('admin', 'select * from public.stock_adjustments where batch_id = ''30000000-0000-0172-0001-000000000090'' and reason = ''fixture'''), 'ok:1', 'active Admin reads the row');
select is(pg_temp.run(p, 'select * from public.stock_adjustments where reason = ''fixture'''), 'ok:0', p || ' reads 0 rows')
from unnest(array['buyer', 'cashier', 'inactive_admin', 'inactive_cashier', 'no_role', 'no_profile']) p;
select is(pg_temp.run('anon', 'select * from public.stock_adjustments'), 'ERR:42501:permission denied for table stock_adjustments', 'anonymous reads: 42501');
select is(pg_temp.run('admin', $q$insert into public.stock_adjustments (batch_id, quantity_change, category, reason, adjusted_by)
  values ('30000000-0000-0172-0001-000000000090', -1, 'damaged', 'x', '00000000-0000-0000-0000-0000000000a1')$q$),
  'ERR:42501:permission denied for table stock_adjustments', 'Admin direct insert: 42501');
select is_empty($$ select 1 from pg_publication_tables where pubname = 'powersync' and tablename = 'stock_adjustments' $$,
  'stock_adjustments is not in the powersync publication');

-- =======================================================================================
-- E. The shared status helper (called directly, as postgres)
-- =======================================================================================
select pg_temp.mk(100, '0:depleted,10:queued,10:queued');
select pg_temp.mk(101, '10:queued,10:active');
select pg_temp.mk(102, '0:depleted,0:depleted');
select pg_temp.mk(103, '0:depleted,10:queued:u');
select pg_temp.mk(104, '0:depleted,10:queued');
select pg_temp.mk(105, '0:depleted,10:queued');
select pg_temp.mk(106, '10:active,10:queued,10:queued');
select pg_temp.mk(107, '10:queued,10:queued:u');
create temp table before_104 as select pg_temp.bs(105) as s;
select public.inventory_batches_set_active(pg_temp.item(100));
select public.inventory_batches_set_active(pg_temp.item(101));
select public.inventory_batches_set_active(pg_temp.item(102));
select public.inventory_batches_set_active(pg_temp.item(103));
select public.inventory_batches_set_active(pg_temp.item(104));
select public.inventory_batches_set_active(pg_temp.item(106));
select public.inventory_batches_set_active(pg_temp.item(107));
select is(pg_temp.bs(100), '0:depleted,10:active,10:queued', 'helper: depleted first batch, next queued becomes active');
select is(pg_temp.bs(101), '10:active,10:queued', 'helper: an older queued batch with stock replaces the active newer one');
select is(pg_temp.bs(102), '0:depleted,0:depleted', 'helper: nothing with stock, nothing changes');
select is(pg_temp.bs(103), '0:depleted,10:queued', 'helper: an unapproved batch is never promoted');
select is(pg_temp.bs(104), '0:depleted,10:active', 'helper: two batches, the second becomes active');
select is(pg_temp.bs(105), (select s from before_104), 'helper: another item is untouched');
select is(pg_temp.bs(106), '10:active,10:queued,10:queued', 'helper: already active target, nothing changes');
select is(pg_temp.bs(107), '10:active,10:queued', 'helper: the approved batch is promoted, the unapproved stays queued');
select is((select prosecdef::text || ':' || (proconfig = array['search_path=""'])::text from pg_proc where proname = 'inventory_batches_set_active' and pronamespace = 'public'::regnamespace),
  'true:true', 'the helper is security definer with an empty search_path');
select is((select has_function_privilege('anon', p.oid, 'execute')::text || has_function_privilege('authenticated', p.oid, 'execute')::text
  || has_function_privilege('service_role', p.oid, 'execute')::text from pg_proc p where proname = 'inventory_batches_set_active' and pronamespace = 'public'::regnamespace),
  'falsefalsetrue', 'the helper is executable by service_role only (not anon, not authenticated)');
select is((select count(*)::int from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.proname = 'inventory_batches_set_active' and a.grantee = 0), 0, 'the helper is not executable by PUBLIC');
select is((select count(*)::int from pg_proc where proname = 'refunds_return_stock' and pronamespace = 'public'::regnamespace
  and prosrc ~ 'inventory_batches_set_active' and prosrc ~ 'for no key update(.|\n)*for update(.|\n)*inventory_batches_set_active'), 1,
  'refunds_return_stock locks inline and then calls the helper');

-- =======================================================================================
-- F and G. adjust_stock
-- =======================================================================================
select is((select prosecdef::text || ':' || (proconfig = array['search_path=""'])::text from pg_proc where proname = 'adjust_stock' and pronamespace = 'public'::regnamespace),
  'true:true', 'adjust_stock is security definer with an empty search_path');
select is((select has_function_privilege('anon', p.oid, 'execute')::text || has_function_privilege('authenticated', p.oid, 'execute')::text
  from pg_proc p where proname = 'adjust_stock' and pronamespace = 'public'::regnamespace),
  'falsetrue', 'adjust_stock is executable by authenticated, not by anon');
select is((select count(*)::int from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.proname = 'adjust_stock' and a.grantee = 0), 0, 'adjust_stock is not executable by PUBLIC');
select is((select pg_get_functiondef(p.oid) ~ 'for no key update(.|\n)*for update'
  from pg_proc p where proname = 'adjust_stock' and pronamespace = 'public'::regnamespace), true,
  'adjust_stock locks the item for no key update, then the batches for update');
select is((select pg_get_function_arguments(p.oid) from pg_proc p where proname = 'adjust_stock' and pronamespace = 'public'::regnamespace),
  'batch_id uuid, quantity_change numeric, category stock_adjustment_category, reason text, adjustment_id uuid DEFAULT NULL::uuid',
  'the parameter names are the PostgREST contract');

-- G1: -3 damaged on A
select pg_temp.mk(1, '10:active,10:queued,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(1, 1)::text, '-3', 'damaged', 'box fell'), '^ok:', 'G1: -3 damaged on A succeeds');
select is(pg_temp.bs(1), '7:active,10:queued,10:queued', 'G1: 7:active,10:queued,10:queued');
select is((select quantity_change::text || '/' || category || '/' || reason || '/' || adjusted_by from public.stock_adjustments where batch_id = pg_temp.bid(1, 1)),
  '-3/damaged/box fell/00000000-0000-0000-0000-0000000000a1', 'G1: one row with the change, category, reason and the Admin');
select is((select r from lastres), 'ok:' || (select id::text from public.stock_adjustments where batch_id = pg_temp.bid(1, 1)), 'G1: the function returned the row id');
select is((select count(*)::int from public.stock_adjustments where batch_id = pg_temp.bid(1, 1)), 1, 'G1: exactly one row');

-- G2: depleting the active batch moves the price
select pg_temp.mk(2, '10:active,10:queued,10:queued');
select is(pg_temp.ps(2), '500/ok', 'G2: price starts at 500');
select matches(pg_temp.adj('admin', pg_temp.bid(2, 1)::text, '-10', 'missing', 'gone'), '^ok:', 'G2: -10 on A succeeds');
select is(pg_temp.bs(2), '0:depleted,10:active,10:queued', 'G2: 0:depleted,10:active,10:queued');
select is(pg_temp.ps(2), '550/ok', 'G2: the price becomes 550');

-- G3: queued B
select pg_temp.mk(3, '10:active,10:queued,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(3, 2)::text, '-5', 'damaged', 'wet'), '^ok:', 'G3: -5 on queued B succeeds');
select is(pg_temp.bs(3), '10:active,5:queued,10:queued', 'G3: 10:active,5:queued,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(3, 2)::text, '-5', 'damaged', 'wet'), '^ok:', 'G3: another -5 on B succeeds');
select is(pg_temp.bs(3), '10:active,0:depleted,10:queued', 'G3: 10:active,0:depleted,10:queued (A stays active)');

-- G4: found and bounds
select pg_temp.mk(4, '8:active');
select is(pg_temp.chk('admin', 4, pg_temp.bid(4, 1)::text, '3', 'found', 'x'), 'ERR:23514:adjustment would take the batch above the quantity purchased', 'G4: +3 found at 8 of 10 fails 23514 and changes nothing');
select is(pg_temp.fx(4), '8:active|0', 'G4: the batch is still 8 and there are 0 rows');
select matches(pg_temp.adj('admin', pg_temp.bid(4, 1)::text, '2', 'found', 'x'), '^ok:', 'G4: +2 found at 8 succeeds');
select is(pg_temp.bs(4), '10:active', 'G4: 10:active');
select pg_temp.mk(5, '10:active');
select is(pg_temp.chk('admin', 5, pg_temp.bid(5, 1)::text, '1', 'found', 'x'), 'ERR:23514:adjustment would take the batch above the quantity purchased', 'G4: +1 at 10 of 10 fails 23514');
select is(pg_temp.chk('admin', 5, pg_temp.bid(5, 1)::text, '-11', 'other', 'x'), 'ERR:23514:adjustment would take the batch below 0', 'G4: -11 at 10 fails 23514');
select pg_temp.mk(6, '0:depleted');
select is(pg_temp.chk('admin', 6, pg_temp.bid(6, 1)::text, '-1', 'damaged', 'x'), 'ERR:23514:adjustment would take the batch below 0', 'G4: -1 on a depleted batch fails 23514');
select pg_temp.mk(7, '9007199254740990:active', 0, true, 9007199254740991);
select is(pg_temp.chk('admin', 7, pg_temp.bid(7, 1)::text, '2', 'found', 'x'), 'ERR:23514:adjustment would take the batch above the quantity purchased', 'G4: purchased 9007199254740991, remaining ...990 refuses +2');
select matches(pg_temp.adj('admin', pg_temp.bid(7, 1)::text, '1', 'found', 'x'), '^ok:', 'G4: the same batch accepts +1');
select is(pg_temp.bs(7), '9007199254740991:active', 'G4: remaining is now the maximum');

-- G5: revive
select pg_temp.mk(10, '0:depleted');
select matches(pg_temp.adj('admin', pg_temp.bid(10, 1)::text, '4', 'found', 'x'), '^ok:', 'revive 1: +4 found on the only depleted batch');
select is(pg_temp.bs(10), '4:active', 'revive 1: 4:active');
select pg_temp.mk(11, '0:depleted,10:active,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(11, 1)::text, '4', 'found', 'x'), '^ok:', 'revive 2: +4 on depleted A');
select is(pg_temp.bs(11), '4:active,10:queued,10:queued', 'revive 2: the older revived batch is active, the newer active one is demoted');
select pg_temp.mk(12, '4:active,0:depleted');
select matches(pg_temp.adj('admin', pg_temp.bid(12, 2)::text, '3', 'found', 'x'), '^ok:', 'revive 3: +3 on depleted B');
select is(pg_temp.bs(12), '4:active,3:queued', 'revive 3: the newer revived batch stays queued');
select pg_temp.mk(13, '0:depleted,0:depleted,10:active');
select matches(pg_temp.adj('admin', pg_temp.bid(13, 2)::text, '3', 'found', 'x'), '^ok:', 'revive 4: +3 on depleted B while C is active');
select is(pg_temp.bs(13), '0:depleted,3:active,10:queued', 'revive 4: B active, C demoted');
select pg_temp.mk(14, '0:depleted,0:depleted');
select matches(pg_temp.adj('admin', pg_temp.bid(14, 2)::text, '2', 'found', 'x'), '^ok:', 'revive 5: +2 on B');
select matches(pg_temp.adj('admin', pg_temp.bid(14, 1)::text, '1', 'found', 'x'), '^ok:', 'revive 5: then +1 on A');
select is(pg_temp.bs(14), '1:active,2:queued', 'revive 5: 1:active,2:queued');
select pg_temp.mk(15, '0:depleted,10:queued:u');
select matches(pg_temp.adj('admin', pg_temp.bid(15, 1)::text, '4', 'found', 'x'), '^ok:', 'revive 6: +4 on A with an unapproved batch present');
select is(pg_temp.bs(15), '4:active,10:queued', 'revive 6: 4:active, the unapproved batch unchanged');
select pg_temp.mk(16, '4:active,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(16, 1)::text, '-4', 'damaged', 'x'), '^ok:', 'revive 7: -4 on the active A');
select is(pg_temp.bs(16), '0:depleted,10:active', 'revive 7: A depleted, B active');
select pg_temp.mk(17, '10:active,5:queued,10:queued');
select matches(pg_temp.adj('admin', pg_temp.bid(17, 2)::text, '2', 'found', 'x'), '^ok:', 'revive 8: +2 on queued B');
select is(pg_temp.bs(17), '10:active,7:queued,10:queued', 'revive 8: a positive change keeps the status');

-- Unapproved only
select pg_temp.mk(18, '10:queued:u');
select is(pg_temp.chk('admin', 18, pg_temp.bid(18, 1)::text, '-1', 'damaged', 'x'), 'ERR:55000:batch is not approved yet', 'unapproved: -1 gives 55000');
select is(pg_temp.chk('admin', 18, pg_temp.bid(18, 1)::text, '1', 'other', 'x'), 'ERR:55000:batch is not approved yet', 'unapproved: +1 gives 55000');
select is(pg_temp.fx(18), '10:queued|0', 'unapproved: nothing changed');

-- Retries
select pg_temp.mk(20, '10:active,10:queued');
select is(pg_temp.adj('admin', pg_temp.bid(20, 1)::text, '-1', 'damaged', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ok:ad172000-0000-0000-0000-000000000020', 'retry: the first call returns the client id');
select is(pg_temp.adj('admin', pg_temp.bid(20, 1)::text, '-1', 'damaged', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ok:ad172000-0000-0000-0000-000000000020', 'retry: the second call succeeds with the same id');
select is(pg_temp.fx(20), '9:active,10:queued|1', 'retry: one row and the quantity changed once');
select is(pg_temp.adj('admin', pg_temp.bid(20, 1)::text, '-1', 'damaged', E' \tretry\n ', 'ad172000-0000-0000-0000-000000000020'), 'ok:ad172000-0000-0000-0000-000000000020', 'retry: the same reason with padding is the same adjustment');
select is(pg_temp.chk('admin', 20, pg_temp.bid(20, 1)::text, '-2', 'damaged', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ERR:23505:adjustment id already used for a different adjustment', 'retry: another quantity gives 23505 and changes nothing');
select is(pg_temp.chk('admin', 20, pg_temp.bid(20, 2)::text, '-1', 'damaged', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ERR:23505:adjustment id already used for a different adjustment', 'retry: another batch gives 23505');
select is(pg_temp.chk('admin', 20, pg_temp.bid(20, 1)::text, '-1', 'missing', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ERR:23505:adjustment id already used for a different adjustment', 'retry: another category gives 23505');
select is(pg_temp.chk('admin', 20, pg_temp.bid(20, 1)::text, '-1', 'damaged', 'other reason', 'ad172000-0000-0000-0000-000000000020'), 'ERR:23505:adjustment id already used for a different adjustment', 'retry: another reason gives 23505');
select is(pg_temp.chk('admin2', 20, pg_temp.bid(20, 1)::text, '-1', 'damaged', 'retry', 'ad172000-0000-0000-0000-000000000020'), 'ERR:23505:adjustment id already used for a different adjustment', 'retry: another Admin gives 23505');
select is(pg_temp.fx(20), '9:active,10:queued|1', 'retry: after all of those nothing changed');
select pg_temp.mk(21, '2:active');
select is(pg_temp.adj('admin', pg_temp.bid(21, 1)::text, '-2', 'damaged', 'last two', 'ad172000-0000-0000-0000-000000000021'), 'ok:ad172000-0000-0000-0000-000000000021', 'replay after the batch dropped: the first call takes A to 0');
select is(pg_temp.chk('admin', 21, pg_temp.bid(21, 1)::text, '-2', 'damaged', 'last two', 'ad172000-0000-0000-0000-000000000021'), 'ok:ad172000-0000-0000-0000-000000000021', 'replay after the batch dropped: the replay succeeds although -2 no longer fits');
select is(pg_temp.fx(21), '0:depleted|1', 'replay after the batch dropped: still one row, A still 0:depleted');
select pg_temp.mk(22, '10:active');
select matches(pg_temp.adj('admin', pg_temp.bid(22, 1)::text, '-1', 'other', 'same'), '^ok:', 'null id: the first call succeeds');
select matches(pg_temp.adj('admin', pg_temp.bid(22, 1)::text, '-1', 'other', 'same'), '^ok:', 'null id: an identical call succeeds');
select is(pg_temp.fx(22), '8:active|2', 'null id: two rows and 2 taken off');

-- Validation: each failing call leaves the batches and the table unchanged
select pg_temp.mk(30, '10:active,10:queued');
select is(pg_temp.chk('admin', 30, null, '-1', 'damaged', 'x'), 'ERR:22023:batch_id is required', 'null batch_id');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, v, 'other', 'x'), 'ERR:22023:quantity_change must be a whole number other than 0, from -9007199254740991 to 9007199254740991', 'quantity_change ' || coalesce(v, 'null') || ' is refused')
from unnest(array[null, '0', '1.5', 'NaN', '9007199254740992', '-9007199254740992', 'Infinity', '-Infinity']) v;
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', null, 'x'), 'ERR:22023:category is required', 'null category');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', 'broken', 'x'), 'ERR:22P02:invalid input value for enum stock_adjustment_category: "broken"', 'unknown category: 22P02');
select is(pg_temp.chk('buyer', 30, pg_temp.bid(30, 1)::text, '-1', 'broken', 'x'), 'ERR:22P02:invalid input value for enum stock_adjustment_category: "broken"', 'unknown category: 22P02 also for a non-Admin');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', 'other', r), 'ERR:22023:reason is required', 'reason of length ' || coalesce(length(r)::text, 'null') || ' is refused')
from unnest(array[null, '', '  ', E'\t', E'\n \t']) r;
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', 'other', repeat('a', 501)), 'ERR:22023:reason must be 500 characters or fewer', '501 characters: 22023');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', 'other', repeat('a', 501) || ' '), 'ERR:22023:reason must be 500 characters or fewer', '501 characters plus a trailing space: 22023');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '-1', 'found', 'x'), 'ERR:22023:a found adjustment must increase stock', 'found with -1');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '1', 'damaged', 'x'), 'ERR:22023:a damaged or missing adjustment must decrease stock', 'damaged with +1');
select is(pg_temp.chk('admin', 30, pg_temp.bid(30, 1)::text, '1', 'missing', 'x'), 'ERR:22023:a damaged or missing adjustment must decrease stock', 'missing with +1');
select is(pg_temp.fx(30), '10:active,10:queued|0', 'after all the validation failures nothing changed');
select matches(pg_temp.adj('admin', pg_temp.bid(30, 2)::text, '-1', 'other', repeat('a', 500)), '^ok:', '500 characters are accepted');
select is((select length(reason) from public.stock_adjustments where batch_id = pg_temp.bid(30, 2)), 500, 'and stored as 500');

-- Reason trimming
select pg_temp.mk(31, '10:active');
select matches(pg_temp.adj('admin', pg_temp.bid(31, 1)::text, '-1', 'other', '  box fell  off the shelf '), '^ok:', 'a padded reason is accepted');
select matches(pg_temp.adj('admin', pg_temp.bid(31, 1)::text, '-1', 'other', E'\t box fell\n'), '^ok:', 'a tab, a space, box fell and a newline is accepted');
select matches(pg_temp.adj('admin', pg_temp.bid(31, 1)::text, '-1', 'other', repeat('a', 500) || '  '), '^ok:', '500 characters plus two trailing spaces are accepted');
select is((select string_agg(reason, '|' order by length(reason)) from public.stock_adjustments where batch_id = pg_temp.bid(31, 1) and length(reason) < 100),
  'box fell|box fell  off the shelf', 'inner spaces are kept, tab, newline and spaces at the ends are trimmed');
select is((select max(length(reason)) from public.stock_adjustments where batch_id = pg_temp.bid(31, 1)), 500, 'the long reason is stored as 500 characters');
select is(pg_temp.chk('admin', 31, pg_temp.bid(31, 1)::text, '-1', 'other', repeat('a', 501) || ' '), 'ERR:22023:reason must be 500 characters or fewer', '501 characters plus a trailing space is refused');

-- created_at strictly increases inside one transaction
select pg_temp.mk(32, '10:active');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select public.adjust_stock(pg_temp.bid(32, 1), -1, 'other', 'first');
select public.adjust_stock(pg_temp.bid(32, 1), -1, 'other', 'second');
select set_config('request.jwt.claims', '', true);
select is((select (array_agg(created_at order by created_at))[1] < (array_agg(created_at order by created_at))[2]
  from public.stock_adjustments where batch_id = pg_temp.bid(32, 1)), true, 'two adjustments in one transaction have a strictly increasing created_at');
select is((select count(distinct created_at)::int from public.stock_adjustments where batch_id = pg_temp.bid(32, 1)), 2, 'the two created_at values differ');
select is((select (a.created_at < now())::text from public.stock_adjustments a where a.batch_id = pg_temp.bid(32, 1) and reason = 'first'), 'false', 'created_at is the clock time, not the transaction start');

-- Callers
select pg_temp.mk(33, '10:active');
select is(pg_temp.chk(p, 33, b, '-1', 'damaged', 'x'), 'ERR:42501:only an active admin can adjust stock', p || ' with ' || label || ': 42501')
from unnest(array['buyer', 'cashier', 'inactive_admin', 'inactive_cashier', 'no_role', 'no_profile', 'no_sub', 'service_role']) p,
  (values (pg_temp.bid(33, 1)::text, 'a real batch'), ('99999999-0000-0000-0000-000000000099', 'an unknown batch')) as t(b, label);
select is(pg_temp.chk(p, 33, null, '-1', 'damaged', 'x'), 'ERR:42501:only an active admin can adjust stock', p || ' with a null batch: 42501 first')
from unnest(array['buyer', 'no_profile']) p;
select is(pg_temp.chk('anon', 33, pg_temp.bid(33, 1)::text, '-1', 'damaged', 'x'), 'ERR:42501:permission denied for function adjust_stock', 'anonymous: permission denied for function');
select is(pg_temp.chk('admin', 33, '99999999-0000-0000-0000-000000000099', '-1', 'damaged', 'x'), 'ERR:P0002:batch 99999999-0000-0000-0000-000000000099 not found', 'Admin with an unknown batch: P0002');
select matches(pg_temp.adj('admin', pg_temp.bid(33, 1)::text, '-1', 'damaged', 'x'), '^ok:', 'active Admin succeeds');
select is((select adjusted_by::text from public.stock_adjustments where batch_id = pg_temp.bid(33, 1)), '00000000-0000-0000-0000-0000000000a1', 'adjusted_by is the Admin');
select is(pg_temp.fx(33), '9:active|1', 'only the Admin call changed anything');

-- item_price_state stays equal to item_prices
select pg_temp.mk(40, '10:active,10:queued');
select pg_temp.mk(41, '5:active');
create temp table before_others as select pg_temp.others(40) as h;
select matches(pg_temp.adj('admin', pg_temp.bid(40, 1)::text, '-3', 'damaged', 'x'), '^ok:', 'state: a partial decrease of the active batch');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals item_prices after a partial decrease');
select is(pg_temp.ps(40), '500/ok', 'state: price still 500');
select is(pg_temp.others(40), (select h from before_others), 'other items'' batches and state rows are unchanged by an adjustment');
select matches(pg_temp.adj('admin', pg_temp.bid(40, 1)::text, '-7', 'missing', 'x'), '^ok:', 'state: depleting the active batch');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals item_prices after depleting the active batch');
select is(pg_temp.ps(40), '550/ok', 'state: the price moves to the next batch');
select matches(pg_temp.adj('admin', pg_temp.bid(41, 1)::text, '-5', 'missing', 'x'), '^ok:', 'state: depleting the only batch');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals item_prices after depleting the only batch');
select is(pg_temp.ps(41), 'null/out', 'state: current_price null, stock_state out');
select matches(pg_temp.adj('admin', pg_temp.bid(41, 1)::text, '5', 'found', 'x'), '^ok:', 'state: reviving it');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals item_prices after reviving');
select is(pg_temp.ps(41), '500/ok', 'state: the price returns');
select pg_temp.mk(42, '10:active', 5);
select matches(pg_temp.adj('admin', pg_temp.bid(42, 1)::text, '-3', 'damaged', 'x'), '^ok:', 'state: a decrease that stays above the threshold');
select is(pg_temp.ps(42), '500/ok', 'state: still ok at 7 of threshold 5');
select matches(pg_temp.adj('admin', pg_temp.bid(42, 1)::text, '-3', 'damaged', 'x'), '^ok:', 'state: a decrease that crosses the threshold');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals item_prices after crossing the threshold');
select is(pg_temp.ps(42), '500/low', 'state: ok becomes low');
select pg_temp.mk(43, '10:active', 8, false);
select matches(pg_temp.adj('admin', pg_temp.bid(43, 1)::text, '-5', 'damaged', 'x'), '^ok:', 'state: an adjustment on an inactive item succeeds');
select is(pg_temp.diff(), 'ok', 'state: item_price_state equals the literal query after an adjustment on an inactive item');
select is(pg_temp.ps(43), '500/low', 'state: the inactive item is low');
select is(pg_temp.bs(43), '5:active', 'state: the inactive item''s batch changed');

-- Nobody changes a quantity by hand
select is(pg_temp.run('admin', 'update public.inventory_batches set quantity_remaining = 1'), 'ERR:42501:permission denied for table inventory_batches', 'as an Admin, update of quantity_remaining still fails 42501');

-- The hash of the fixtures row set is untouched by the read-only checks above
select is((select count(*)::int from public.stock_adjustments where id = 'ad172000-0000-0000-0000-000000000001'), 1, 'the fixture row is still there');

-- =======================================================================================
-- C (widened privileges): the trigger backstop still works
-- =======================================================================================
create temp table hash2 as select pg_temp.h() as h;
grant update, delete on public.stock_adjustments to authenticated;
create policy tmp_all_stock_adjustments on public.stock_adjustments for all to authenticated using (true) with check (true);
select is(pg_temp.run('admin', 'update public.stock_adjustments set quantity_change = 5'), 'ERR:23000:stock_adjustments is append-only', 'with widened grants the Admin update still fails 23000');
select is(pg_temp.run('admin', 'delete from public.stock_adjustments'), 'ERR:23000:stock_adjustments is append-only', 'with widened grants the Admin delete still fails 23000');
revoke update, delete on public.stock_adjustments from authenticated;
drop policy tmp_all_stock_adjustments on public.stock_adjustments;
select is(pg_temp.h(), (select h from hash2), 'no row changed under widened grants');

select * from finish();
rollback;
