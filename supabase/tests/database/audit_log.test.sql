begin;
select plan(222);

-- Audit log (issue #45): the append-only audit_log table, the internal audit_write function,
-- the Admin-only view admin_audit_log and the seven hooks (approve_submission,
-- reject_submission, adjust_stock, resolve_flag, admin_assign_new_user, admin_set_user_role,
-- admin_set_user_active). `supabase test db` runs on the seeded database, so this file creates
-- its own users, items and rows (ids ending in 45), asserts only on them or on totals taken
-- before and after one call, and never touches the seed rows. Fixtures are written as the
-- postgres superuser; callers are simulated by pg_temp.call, which sets the role and the JWT
-- claims like the security matrix does.

-- Users. a1 and a2 active Admins; a3 inactive Admin; b1 Buyer; c1 Cashier; d1 no role;
-- e1 no role (given a role by the tests); f1 Buyer who is deleted at the end; e2 has no profile.
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000' || c)::uuid, c || '@example.com'
from unnest(array['a1', 'a2', 'a3', 'b1', 'c1', 'd1', 'e1', 'f1', 'e2']) c;
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[12]$';
update public.profiles set role = 'admin', active = false where id::text ~ '-0000000000a3$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000(b1|f1)$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';
delete from public.profiles where id::text ~ '-0000000000e2$';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('service_role', 'service_role', '{"role":"service_role"}'),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('admin2', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}'),
  ('inactive_admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  ('no_role', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}'),
  ('no_profile', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}'),
  ('no_sub', 'authenticated', '{"role":"authenticated"}'),
  ('anon', 'anon', '{"role":"anon"}');

-- Ids.
create function pg_temp.u(c text) returns uuid language sql as
  $$ select ('00000000-0000-0000-0000-0000000000' || c)::uuid $$;
create function pg_temp.sub(n int) returns uuid language sql as
  $$ select ('20000000-0000-0045-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.flg(n int) returns uuid language sql as
  $$ select ('f1a90000-0000-0045-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bat(n int) returns uuid language sql as
  $$ select ('30000000-0000-0045-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.itm(n int) returns uuid language sql as
  $$ select ('10000000-0000-0045-0000-' || lpad(n::text, 12, '0'))::uuid $$;

-- Fixtures. Item 1 has no batch (submissions 1 and 2 become its active, then queued batch);
-- item 2 has batches 1 (active, 10 of 10) and 2 (queued, 2 of 10); item 3 has batch 3
-- (active, 10 of 10), used for the audit-failure case.
insert into public.items (id, name, unit, reorder_threshold, target_stock, active)
select pg_temp.itm(n), 'A45-' || n, 'tin', 0, 1000, true from generate_series(1, 3) n;
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
  quantity_remaining, status, approved_at) values
  (pg_temp.bat(1), pg_temp.itm(2), 800, 1000, 10, 10, 'active', '2026-01-01 00:00:00+00'),
  (pg_temp.bat(2), pg_temp.itm(2), 800, 1000, 10, 2, 'queued', '2026-01-02 00:00:00+00'),
  (pg_temp.bat(3), pg_temp.itm(3), 800, 1000, 10, 10, 'active', '2026-01-01 00:00:00+00');
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, buyer_id, captured_at)
select pg_temp.sub(n), 'melchior'::public.purchase_mode, pg_temp.itm(case when n <= 2 then 1 else 3 end),
  10, 1000, 10000, pg_temp.u('b1'), now()
from generate_series(1, 9) n;
insert into public.flags (id, type, reference_type, reference_id, details)
select pg_temp.flg(n), 'photo_suspect', 'submission', pg_temp.sub(n), '{"reason":"blurry"}'
from generate_series(1, 7) n;

-- Helpers. n(action, target) = entries of that action for that target; total() = all entries.
create function pg_temp.n(a text, t uuid) returns bigint language sql as
  $$ select count(*) from public.audit_log where action = a and target_id = t $$;
create function pg_temp.total() returns bigint language sql as
  $$ select count(*) from public.audit_log $$;
create function pg_temp.entry(a text, t uuid) returns public.audit_log language sql as
  $$ select * from public.audit_log where action = a and target_id = t order by created_at, id limit 1 $$;

-- Runs a statement as principal p. A successful statement stays; a failing one is rolled back
-- to its own savepoint. Returns 'ok' or 'ERR:<sqlstate>'.
create function pg_temp.call(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt;
    res := 'ok';
  exception when others then
    res := 'ERR:' || sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;
-- Same, appending ' ADDED' when the log has more rows afterwards (a failed call must add none).
create function pg_temp.fail(p text, stmt text) returns text language plpgsql as $f$
declare before bigint := pg_temp.total(); res text;
begin
  res := pg_temp.call(p, stmt);
  return res || case when pg_temp.total() = before then '' else ' ADDED' end;
end $f$;
-- Runs a statement as principal p, always rolled back; returns 'ok:<rows>' or 'ERR:<state>:<msg>'.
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

-- ---------------------------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------------------------
select is((select string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' order by ordinal_position)
  from information_schema.columns where table_schema = 'public' and table_name = 'audit_log'),
  'id:uuid:NO,actor_id:uuid:NO,action:text:NO,target_type:text:NO,target_id:uuid:NO,before:jsonb:YES,after:jsonb:NO,created_at:timestamp with time zone:NO',
  'audit_log has exactly the specified columns');
select is_empty($$ select conname from pg_constraint where conrelid = 'public.audit_log'::regclass
  and contype = 'f' $$, 'audit_log has no foreign key');
select is((select count(*)::int from pg_constraint where conrelid = 'public.audit_log'::regclass and contype = 'p'),
  1, 'audit_log has a primary key');
select is((select pg_get_expr(adbin, adrelid) from pg_attrdef
  where adrelid = 'public.audit_log'::regclass and adnum = (select attnum from pg_attribute
    where attrelid = 'public.audit_log'::regclass and attname = 'created_at')),
  'clock_timestamp()', 'created_at defaults to clock_timestamp()');
select ok((select indexdef from pg_indexes where schemaname = 'public' and tablename = 'audit_log'
  and indexname = 'audit_log_created_at_id_idx') like '%(created_at DESC, id DESC)',
  'index on (created_at desc, id desc)');
select ok((select indexdef from pg_indexes where schemaname = 'public' and tablename = 'audit_log'
  and indexname = 'audit_log_action_created_at_id_idx') like '%(action, created_at DESC, id DESC)',
  'index on (action, created_at desc, id desc)');
select is_empty($$ select 1 from public.audit_log where false $$, 'audit_log can be queried by the owner');
select is((select pg_get_constraintdef(oid) from pg_constraint
  where conrelid = 'public.audit_log'::regclass and conname = 'audit_log_action_check'),
  $$CHECK ((action = ANY (ARRAY['submission_approved'::text, 'submission_rejected'::text, 'stock_adjusted'::text, 'flag_resolved'::text, 'user_created'::text, 'user_role_changed'::text, 'user_deactivated'::text, 'user_reactivated'::text, 'items_merged'::text, 'item_created'::text, 'item_updated'::text, 'item_deactivated'::text, 'item_reactivated'::text, 'user_password_changed'::text])))$$,
  'the action check lists exactly the fourteen actions');
select throws_ok($$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), 'price_set', 'batch', gen_random_uuid(), '{}')$$,
  '23514', null, 'an unknown action is refused');
select is_empty($$ select tablename from pg_publication_tables where tablename in ('audit_log', 'admin_audit_log') $$,
  'audit_log is in no publication (not synced)');
select is((select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass), true, 'RLS is on');
select is((select string_agg(policyname || ':' || cmd, ',') from pg_policies where tablename = 'audit_log'),
  'audit_log_select_admin:SELECT', 'the only policy is audit_log_select_admin');
select is((select string_agg(p, ',' order by p) from unnest(array['select', 'insert', 'update', 'delete', 'truncate',
  'references', 'trigger']) p where has_table_privilege('authenticated', 'public.audit_log', p)),
  'select', 'authenticated holds select and nothing else on audit_log');
select is_empty($$ select p from unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p
  where has_table_privilege('anon', 'public.audit_log', p) or has_table_privilege('anon', 'public.admin_audit_log', p) $$,
  'anon holds no privilege on audit_log or admin_audit_log');
select is_empty($$ select r from unnest(array['public', 'anon', 'authenticated', 'service_role']) r
  where has_function_privilege(r, 'public.audit_write(uuid, text, text, uuid, jsonb, jsonb)', 'execute') $$,
  'nobody but the owner can execute audit_write');
select is((select string_agg(attname::text, ',' order by attnum) from pg_attribute
  where attrelid = 'public.admin_audit_log'::regclass and attnum > 0 and not attisdropped),
  'id,actor_id,action,target_type,target_id,before,after,created_at,actor_email,target_email',
  'the view returns the log columns plus actor_email and target_email, nothing else of auth.users');
select is((select string_agg(p, ',' order by p) from unnest(array['select', 'insert', 'update', 'delete'])p
  where has_table_privilege('authenticated', 'public.admin_audit_log', p)), 'select',
  'authenticated holds select only on the view');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.audit_log'::regclass
  and not tgisinternal and tgenabled = 'A'), 2, 'both append-only triggers are enabled always');

-- ---------------------------------------------------------------------------------------
-- approve_submission
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', format('select public.approve_submission(%L, 1500)', pg_temp.sub(1))), 'ok',
  'a1 approves submission 1 at 1500');
select is(pg_temp.n('submission_approved', pg_temp.sub(1)), 1::bigint, 'one submission_approved entry');
select is((pg_temp.entry('submission_approved', pg_temp.sub(1))).actor_id, pg_temp.u('a1'), 'actor is a1');
select is((pg_temp.entry('submission_approved', pg_temp.sub(1))).target_type, 'submission', 'target_type is submission');
select is((pg_temp.entry('submission_approved', pg_temp.sub(1))).before, '{"status":"pending"}'::jsonb, 'before is pending');
select is((pg_temp.entry('submission_approved', pg_temp.sub(1))).after,
  jsonb_build_object('status', 'approved',
    'batch_id', (select id from public.inventory_batches where source_submission_id = pg_temp.sub(1)),
    'item_id', pg_temp.itm(1), 'selling_price', 1500, 'cost_price', 1000, 'quantity', 10,
    'batch_status', 'active'),
  'after has status, batch_id, item_id, selling_price, cost_price, quantity and batch_status');
select is(jsonb_typeof((pg_temp.entry('submission_approved', pg_temp.sub(1))).after -> 'selling_price'), 'number',
  'selling_price is a JSON number');
select is((pg_temp.entry('submission_approved', pg_temp.sub(1))).after -> 'selling_price', '1500'::jsonb,
  'selling_price is 1500 (integer pesewas)');
select is(pg_temp.call('admin2', format('select public.approve_submission(%L, 1600)', pg_temp.sub(2))), 'ok',
  'a2 approves submission 2 (the item already has an active batch)');
select is((pg_temp.entry('submission_approved', pg_temp.sub(2))).actor_id, pg_temp.u('a2'), 'actor is a2');
select is((pg_temp.entry('submission_approved', pg_temp.sub(2))).after ->> 'batch_status', 'queued',
  'the second batch is recorded as queued');
select is(pg_temp.fail('admin', format('select public.approve_submission(%L, 1500)', pg_temp.sub(1))),
  'ERR:55000', 'approving twice fails (55000), no entry');
select is(pg_temp.n('submission_approved', pg_temp.sub(1)), 1::bigint, 'still exactly one submission_approved entry');
select is(pg_temp.fail('buyer', format('select public.approve_submission(%L, 1500)', pg_temp.sub(3))),
  'ERR:42501', 'a Buyer cannot approve (42501), no entry');
select is(pg_temp.fail('admin', 'select public.approve_submission(gen_random_uuid(), 1500)'),
  'ERR:P0002', 'an unknown submission fails (P0002), no entry');
select is(pg_temp.fail('admin', format('select public.approve_submission(%L, -5)', pg_temp.sub(3))),
  'ERR:22023', 'a bad price fails (22023), no entry');
select is((select status::text from public.purchase_submissions where id = pg_temp.sub(3)), 'pending',
  'the failed approvals left submission 3 pending');

-- ---------------------------------------------------------------------------------------
-- reject_submission
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', format('select public.reject_submission(%L, %L)', pg_temp.sub(3), ' too blurry ')), 'ok',
  'a1 rejects submission 3');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(3))).actor_id, pg_temp.u('a1'), 'reject: actor is a1');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(3))).target_type, 'submission', 'reject: target_type is submission');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(3))).before, '{"status":"pending"}'::jsonb, 'reject: before is pending');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(3))).after,
  jsonb_build_object('status', 'rejected',
    'rejection_reason', (select rejection_reason from public.purchase_submissions where id = pg_temp.sub(3))),
  'reject: after has the reason exactly as stored');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(3))).after ->> 'rejection_reason', ' too blurry ',
  'the reason is not trimmed');
select is(pg_temp.call('admin2', format('select public.reject_submission(%L, %L)', pg_temp.sub(4), 'duplicate')), 'ok',
  'a2 rejects submission 4');
select is((pg_temp.entry('submission_rejected', pg_temp.sub(4))).actor_id, pg_temp.u('a2'), 'reject: actor is a2');
select is(pg_temp.fail('admin', format('select public.reject_submission(%L, %L)', pg_temp.sub(3), 'again')),
  'ERR:55000', 'rejecting twice fails (55000), no entry');
select is(pg_temp.fail('cashier', format('select public.reject_submission(%L, %L)', pg_temp.sub(5), 'no')),
  'ERR:42501', 'a Cashier cannot reject (42501), no entry');
select is(pg_temp.fail('admin', format('select public.reject_submission(%L, %L)', gen_random_uuid(), 'no')),
  'ERR:P0002', 'rejecting an unknown submission fails (P0002), no entry');

-- ---------------------------------------------------------------------------------------
-- resolve_flag
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', format('select public.resolve_flag(%L, %L)', pg_temp.flg(1), 'checked')), 'ok',
  'a1 resolves flag 1');
select is((pg_temp.entry('flag_resolved', pg_temp.flg(1))).actor_id, pg_temp.u('a1'), 'resolve: actor is a1');
select is((pg_temp.entry('flag_resolved', pg_temp.flg(1))).target_type, 'flag', 'resolve: target_type is flag');
select is((pg_temp.entry('flag_resolved', pg_temp.flg(1))).before, '{"status":"open"}'::jsonb, 'resolve: before is open');
select is((pg_temp.entry('flag_resolved', pg_temp.flg(1))).after,
  '{"status":"resolved","resolution_note":"checked"}'::jsonb, 'resolve: after has the note');
select is(pg_temp.call('admin2', format('select public.resolve_flag(%L, %L)', pg_temp.flg(2), 'seen')), 'ok',
  'a2 resolves flag 2');
select is((pg_temp.entry('flag_resolved', pg_temp.flg(2))).actor_id, pg_temp.u('a2'), 'resolve: actor is a2');
select is(pg_temp.fail('admin', format('select public.resolve_flag(%L, %L)', pg_temp.flg(1), 'again')),
  'ERR:55000', 'resolving twice fails (55000), no entry');
select is(pg_temp.fail('buyer', format('select public.resolve_flag(%L, %L)', pg_temp.flg(3), 'x')),
  'ERR:42501', 'a Buyer cannot resolve (42501), no entry');
select is(pg_temp.fail('admin', format('select public.resolve_flag(%L, %L)', gen_random_uuid(), 'x')),
  'ERR:P0002', 'resolving an unknown flag fails (P0002), no entry');

-- ---------------------------------------------------------------------------------------
-- adjust_stock
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', format('select public.adjust_stock(%L, -3, %L, %L, %L)',
  pg_temp.bat(1), 'damaged', 'broke', '45000000-0000-0000-0000-000000000001')), 'ok', 'a1 adjusts batch 1 by -3');
select is(pg_temp.n('stock_adjusted', pg_temp.bat(1)), 1::bigint, 'one stock_adjusted entry');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(1))).actor_id, pg_temp.u('a1'), 'adjust: actor is a1');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(1))).target_type, 'batch', 'adjust: target_type is batch');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(1))).before, '{"quantity_remaining":10,"status":"active"}'::jsonb,
  'adjust: before has quantity_remaining and status');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(1))).after,
  jsonb_build_object('quantity_remaining', 7, 'status', 'active',
    'adjustment_id', '45000000-0000-0000-0000-000000000001'::uuid, 'quantity_change', -3,
    'category', 'damaged', 'reason', 'broke'),
  'adjust: after has the new quantity, the adjustment id, the change, the category and the reason');
select is(pg_temp.call('admin', format('select public.adjust_stock(%L, -3, %L, %L, %L)',
  pg_temp.bat(1), 'damaged', 'broke', '45000000-0000-0000-0000-000000000001')), 'ok',
  'the same adjustment sent again is accepted (idempotent replay)');
select is(pg_temp.n('stock_adjusted', pg_temp.bat(1)), 1::bigint, 'a replay writes no second entry');
select is((select quantity_remaining from public.inventory_batches where id = pg_temp.bat(1)), 7::numeric,
  'the replay did not change the batch again');
select is(pg_temp.call('admin2', format('select public.adjust_stock(%L, 1, %L, %L)', pg_temp.bat(1), 'found', 'recount')),
  'ok', 'a2 adjusts batch 1 by +1');
select is((select actor_id from public.audit_log where action = 'stock_adjusted' and target_id = pg_temp.bat(1)
  and after ->> 'reason' = 'recount'), pg_temp.u('a2'), 'adjust: actor is a2 for the second adjustment');
select is(pg_temp.call('admin', format('select public.adjust_stock(%L, -2, %L, %L)', pg_temp.bat(2), 'missing', 'gone')),
  'ok', 'a1 empties the queued batch 2');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(2))).before, '{"quantity_remaining":2,"status":"queued"}'::jsonb,
  'adjust: before status is queued');
select is((pg_temp.entry('stock_adjusted', pg_temp.bat(2))).after ->> 'status', 'depleted',
  'adjust: after status is depleted');
select is(pg_temp.fail('admin', format('select public.adjust_stock(%L, -100, %L, %L)', pg_temp.bat(1), 'missing', 'x')),
  'ERR:23514', 'an adjustment below 0 fails (23514), no entry');
select is(pg_temp.fail('buyer', format('select public.adjust_stock(%L, -1, %L, %L)', pg_temp.bat(1), 'missing', 'x')),
  'ERR:42501', 'a Buyer cannot adjust (42501), no entry');
select is(pg_temp.fail('admin', format('select public.adjust_stock(%L, -1, %L, %L)', gen_random_uuid(), 'missing', 'x')),
  'ERR:P0002', 'an unknown batch fails (P0002), no entry');

-- ---------------------------------------------------------------------------------------
-- User functions (called as service_role with p_actor, like the admin-users Edge Function)
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('e1'), 'buyer')), 'ok', 'a1 assigns e1 the role buyer');
select is(pg_temp.n('user_created', pg_temp.u('e1')), 1::bigint, 'one user_created entry');
select is((pg_temp.entry('user_created', pg_temp.u('e1'))).actor_id, pg_temp.u('a1'), 'assign: actor is a1');
select is((pg_temp.entry('user_created', pg_temp.u('e1'))).target_type, 'user', 'assign: target_type is user');
select is((pg_temp.entry('user_created', pg_temp.u('e1'))).before, null::jsonb, 'assign: before is null');
select is((pg_temp.entry('user_created', pg_temp.u('e1'))).after,
  (select to_jsonb(p) from public.profiles p where p.id = pg_temp.u('e1')),
  'assign: after is the profile');
select is((select array_agg(k order by k) from jsonb_object_keys((pg_temp.entry('user_created', pg_temp.u('e1'))).after) k),
  array['active', 'created_at', 'display_name', 'id', 'role'], 'assign: after has id, role, active, created_at and display_name only');
select is(pg_temp.call('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('a2'), pg_temp.u('e1'), 'buyer')), 'ok', 'assigning the same role again is accepted');
select is(pg_temp.n('user_created', pg_temp.u('e1')), 1::bigint, 'a no-op assign writes no entry');

select is(pg_temp.call('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('b1'), 'cashier')), 'ok', 'a1 changes b1 from buyer to cashier');
select is((pg_temp.entry('user_role_changed', pg_temp.u('b1'))).actor_id, pg_temp.u('a1'), 'role: actor is a1');
select is((pg_temp.entry('user_role_changed', pg_temp.u('b1'))).before ->> 'role', 'buyer', 'role: before.role is buyer');
select is((pg_temp.entry('user_role_changed', pg_temp.u('b1'))).after ->> 'role', 'cashier', 'role: after.role is cashier');
select is((pg_temp.entry('user_role_changed', pg_temp.u('b1'))).target_type, 'user', 'role: target_type is user');
select is(pg_temp.call('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a2'), pg_temp.u('c1'), 'buyer')), 'ok', 'a2 changes c1 from cashier to buyer');
select is((pg_temp.entry('user_role_changed', pg_temp.u('c1'))).actor_id, pg_temp.u('a2'), 'role: actor is a2');
select is(pg_temp.call('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('b1'), 'cashier')), 'ok', 'setting the role a user already has is accepted');
select is(pg_temp.n('user_role_changed', pg_temp.u('b1')), 1::bigint, 'a no-op role change writes no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('a1'), 'buyer')), 'ERR:UM001', 'changing yourself fails (UM001), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a1'), gen_random_uuid(), 'buyer')), 'ERR:P0002', 'an unknown user fails (P0002), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('d1'), pg_temp.u('b1'), 'buyer')), 'ERR:42501', 'a non-Admin actor fails (42501), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a3'), pg_temp.u('b1'), 'buyer')), 'ERR:42501', 'an inactive Admin actor fails (42501), no entry');

select is(pg_temp.call('service_role', format('select public.admin_set_user_active(%L, %L, false)',
  pg_temp.u('a1'), pg_temp.u('d1'))), 'ok', 'a1 deactivates d1');
select is((pg_temp.entry('user_deactivated', pg_temp.u('d1'))).actor_id, pg_temp.u('a1'), 'deactivate: actor is a1');
select is((pg_temp.entry('user_deactivated', pg_temp.u('d1'))).before ->> 'active', 'true', 'deactivate: before.active is true');
select is((pg_temp.entry('user_deactivated', pg_temp.u('d1'))).after ->> 'active', 'false', 'deactivate: after.active is false');
select is(pg_temp.call('service_role', format('select public.admin_set_user_active(%L, %L, true)',
  pg_temp.u('a2'), pg_temp.u('d1'))), 'ok', 'a2 reactivates d1');
select is((pg_temp.entry('user_reactivated', pg_temp.u('d1'))).actor_id, pg_temp.u('a2'), 'reactivate: actor is a2');
select is((pg_temp.entry('user_reactivated', pg_temp.u('d1'))).before ->> 'active', 'false', 'reactivate: before.active is false');
select is((pg_temp.entry('user_reactivated', pg_temp.u('d1'))).after ->> 'active', 'true', 'reactivate: after.active is true');
select is(pg_temp.call('service_role', format('select public.admin_set_user_active(%L, %L, true)',
  pg_temp.u('a1'), pg_temp.u('d1'))), 'ok', 'reactivating an active user is accepted');
select is(pg_temp.n('user_reactivated', pg_temp.u('d1')), 1::bigint, 'a no-op active change writes no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_active(%L, %L, false)',
  pg_temp.u('a1'), pg_temp.u('a1'))), 'ERR:UM001', 'deactivating yourself fails (UM001), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_active(%L, %L, false)',
  pg_temp.u('a1'), gen_random_uuid())), 'ERR:P0002', 'deactivating an unknown user fails (P0002), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('b1'), pg_temp.u('d1'), 'buyer')), 'ERR:42501', 'assign by a non-Admin actor fails (42501), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('a1'), 'buyer')), 'ERR:UM001', 'assigning yourself fails (UM001), no entry');
select is(pg_temp.fail('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('a1'), gen_random_uuid(), 'buyer')), 'ERR:P0002', 'assigning an unknown user fails (P0002), no entry');

-- ---------------------------------------------------------------------------------------
-- Order and actors: two Admins act in turn; each entry carries its own actor, in time order.
-- ---------------------------------------------------------------------------------------
select is(pg_temp.call('admin', format('select public.resolve_flag(%L, %L)', pg_temp.flg(4), 'first')), 'ok',
  'order: admin Admin resolves flag 4');
select is(pg_temp.call('admin2', format('select public.resolve_flag(%L, %L)', pg_temp.flg(5), 'second')), 'ok',
  'order: admin2 Admin resolves flag 5');
select is(pg_temp.call('admin', format('select public.resolve_flag(%L, %L)', pg_temp.flg(6), 'third')), 'ok',
  'order: admin Admin resolves flag 6');
select is((select array_agg(actor_id order by created_at, id) from public.audit_log
  where action = 'flag_resolved' and target_id in (pg_temp.flg(4), pg_temp.flg(5), pg_temp.flg(6))),
  array[pg_temp.u('a1'), pg_temp.u('a2'), pg_temp.u('a1')], 'entries ordered by created_at carry their own actors');
select is((select count(distinct created_at)::int from public.audit_log
  where action = 'flag_resolved' and target_id in (pg_temp.flg(4), pg_temp.flg(5), pg_temp.flg(6))), 3,
  'created_at differs between entries of one transaction (clock_timestamp)');

-- No password, token or e-mail address in any entry of this file.
select is((select count(*)::int from public.audit_log
  where actor_id::text ~ '-0000000000[a-f][0-9]$'
    and ((coalesce(before::text, '') || after::text) ~* '(password|token|secret|@)')), 0,
  'no entry contains a password, a token or an e-mail address');

-- ---------------------------------------------------------------------------------------
-- The audit insert is part of the action: if it fails, the action fails and nothing changes.
-- ---------------------------------------------------------------------------------------
create function public.zz_audit_boom() returns trigger language plpgsql as $$
begin raise exception 'audit is down' using errcode = 'XX045'; end $$;
create trigger zz_audit_boom before insert on public.audit_log
  for each row execute function public.zz_audit_boom();
select is(pg_temp.fail('admin', format('select public.approve_submission(%L, 1500)', pg_temp.sub(5))),
  'ERR:XX045', 'approve fails when the audit insert fails');
select is((select status::text from public.purchase_submissions where id = pg_temp.sub(5)), 'pending',
  'approve: the submission is still pending');
select is((select count(*)::int from public.inventory_batches where source_submission_id = pg_temp.sub(5)), 0,
  'approve: no batch was created');
select is(pg_temp.fail('admin', format('select public.reject_submission(%L, %L)', pg_temp.sub(5), 'no')),
  'ERR:XX045', 'reject fails when the audit insert fails');
select is((select status::text from public.purchase_submissions where id = pg_temp.sub(5)), 'pending',
  'reject: the submission is still pending');
select is(pg_temp.fail('admin', format('select public.resolve_flag(%L, %L)', pg_temp.flg(7), 'x')),
  'ERR:XX045', 'resolve fails when the audit insert fails');
select is((select status::text from public.flags where id = pg_temp.flg(7)), 'open', 'resolve: the flag is still open');
select is(pg_temp.fail('admin', format('select public.adjust_stock(%L, -1, %L, %L)', pg_temp.bat(3), 'missing', 'x')),
  'ERR:XX045', 'adjust fails when the audit insert fails');
select is((select quantity_remaining from public.inventory_batches where id = pg_temp.bat(3)), 10::numeric,
  'adjust: the batch is unchanged');
select is((select count(*)::int from public.stock_adjustments where batch_id = pg_temp.bat(3)), 0,
  'adjust: no adjustment was stored');
select is(pg_temp.fail('service_role', format('select public.admin_assign_new_user(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('d1'), 'cashier')), 'ERR:XX045', 'assign fails when the audit insert fails');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_role(%L, %L, %L)',
  pg_temp.u('a1'), pg_temp.u('d1'), 'cashier')), 'ERR:XX045', 'set role fails when the audit insert fails');
select is(pg_temp.fail('service_role', format('select public.admin_set_user_active(%L, %L, false)',
  pg_temp.u('a1'), pg_temp.u('d1'))), 'ERR:XX045', 'set active fails when the audit insert fails');
select is((select coalesce(role::text, 'none') || ':' || active::text from public.profiles where id = pg_temp.u('d1')),
  'none:true', 'user functions: the profile of d1 is unchanged');
drop trigger zz_audit_boom on public.audit_log;
drop function public.zz_audit_boom();

-- ---------------------------------------------------------------------------------------
-- Immutability: UPDATE, DELETE and TRUNCATE (with and without cascade) fail for everybody.
-- No grant: 42501. Owner and service_role reach the trigger: 23000.
-- ---------------------------------------------------------------------------------------
insert into public.audit_log (id, actor_id, action, target_type, target_id, before, after)
values ('a0450000-0000-0000-0000-000000000001', pg_temp.u('a1'), 'flag_resolved', 'flag', pg_temp.flg(7),
  '{"status":"open"}', '{"status":"resolved","resolution_note":"seeded"}');

select is(pg_temp.run(p.name, s.sql),
  case when p.name in ('owner', 'service_role') then 'ERR:23000:audit_log is append-only'
    else 'ERR:42501:permission denied for table audit_log' end,
  format('%s: %s fails', p.name, s.op))
from pg_temp.pr p cross join (values
  ('update', 'update public.audit_log set after = ''{}'''),
  ('no-op update', 'update public.audit_log set id = id'),
  ('delete', 'delete from public.audit_log'),
  ('truncate', 'truncate public.audit_log'),
  ('truncate cascade', 'truncate public.audit_log cascade')) as s(op, sql)
order by p.name, s.op;

select is(pg_temp.run('owner', 'set local session_replication_role = replica; update public.audit_log set id = id'),
  'ERR:23000:audit_log is append-only', 'the update trigger also fires under session_replication_role = replica');
select is(pg_temp.run('owner', 'set local session_replication_role = replica; delete from public.audit_log'),
  'ERR:23000:audit_log is append-only', 'the delete trigger also fires under session_replication_role = replica');
select is(pg_temp.run('owner', 'set local session_replication_role = replica; truncate public.audit_log'),
  'ERR:23000:audit_log is append-only', 'the truncate trigger also fires under session_replication_role = replica');
select is(pg_temp.run('admin', $$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), 'flag_resolved', 'flag', gen_random_uuid(), '{}')$$),
  'ERR:42501:permission denied for table audit_log', 'an Admin cannot insert into audit_log directly');
select is(pg_temp.run('service_role', $$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), 'flag_resolved', 'flag', gen_random_uuid(), '{}')$$),
  'ok:1', 'service_role can still insert directly (decision 4)');
select is(pg_temp.run('admin', $$select public.audit_write(gen_random_uuid(), 'flag_resolved', 'flag', gen_random_uuid(), null, '{}')$$),
  'ERR:42501:permission denied for function audit_write', 'an Admin cannot call audit_write');
select is(pg_temp.run('service_role', $$select public.audit_write(gen_random_uuid(), 'flag_resolved', 'flag', gen_random_uuid(), null, '{}')$$),
  'ERR:42501:permission denied for function audit_write', 'service_role cannot call audit_write');

-- ---------------------------------------------------------------------------------------
-- Read access, table and view. The seeded entry belongs to a1. The owner and service_role read
-- the table (no Admin identity needed) but get nothing from the view, which checks for an Admin.
-- ---------------------------------------------------------------------------------------
select is(pg_temp.run(p.name, 'select * from public.audit_log where id = ''a0450000-0000-0000-0000-000000000001'''),
  e.t, format('table: %s reads %s', p.name, e.t))
from (values ('owner', 'ok:1'), ('service_role', 'ok:1'), ('admin', 'ok:1'), ('admin2', 'ok:1'),
  ('inactive_admin', 'ok:0'), ('buyer', 'ok:0'), ('cashier', 'ok:0'), ('no_role', 'ok:0'),
  ('no_profile', 'ok:0'), ('no_sub', 'ok:0'),
  ('anon', 'ERR:42501:permission denied for table audit_log')) e(name, t)
join pg_temp.pr p on p.name = e.name
order by p.name;
select is(pg_temp.run(p.name, 'select * from public.admin_audit_log where id = ''a0450000-0000-0000-0000-000000000001'''),
  e.t, format('view: %s reads %s', p.name, e.t))
from (values ('owner', 'ok:0'), ('service_role', 'ok:0'), ('admin', 'ok:1'), ('admin2', 'ok:1'),
  ('inactive_admin', 'ok:0'), ('buyer', 'ok:0'), ('cashier', 'ok:0'), ('no_role', 'ok:0'),
  ('no_profile', 'ok:0'), ('no_sub', 'ok:0'),
  ('anon', 'ERR:42501:permission denied for view admin_audit_log')) e(name, t)
join pg_temp.pr p on p.name = e.name
order by p.name;
select is(pg_temp.run('admin', 'select * from public.admin_audit_log'),
  'ok:' || (select count(*) from public.audit_log), 'the Admin sees every entry through the view');

-- ---------------------------------------------------------------------------------------
-- Email columns (read as the Admin a1).
-- ---------------------------------------------------------------------------------------
insert into public.audit_log (id, actor_id, action, target_type, target_id, before, after)
values ('a0450000-0000-0000-0000-000000000002', pg_temp.u('f1'), 'user_role_changed', 'user', pg_temp.u('f1'),
  '{"role":"buyer"}', '{"role":"cashier"}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select is((select actor_email from public.admin_audit_log where id = 'a0450000-0000-0000-0000-000000000001'),
  'a1@example.com', 'a live actor shows their e-mail');
select is((select target_email from public.admin_audit_log where id = 'a0450000-0000-0000-0000-000000000001'),
  null::text, 'a flag target has no target_email');
select is((select actor_email || '/' || target_email from public.admin_audit_log
  where action = 'user_created' and target_id = '00000000-0000-0000-0000-0000000000e1'),
  'a1@example.com/e1@example.com', 'a user target shows the target e-mail');
select is((select actor_email || '/' || target_email from public.admin_audit_log
  where id = 'a0450000-0000-0000-0000-000000000002'),
  'f1@example.com/f1@example.com', 'before deletion both e-mails of f1 show');
reset role;
select set_config('request.jwt.claims', '', true);
delete from auth.users where id = pg_temp.u('f1');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select is((select actor_email from public.admin_audit_log where id = 'a0450000-0000-0000-0000-000000000002'),
  null::text, 'a deleted actor stays visible with a null actor_email');
select is((select target_email from public.admin_audit_log where id = 'a0450000-0000-0000-0000-000000000002'),
  null::text, 'a deleted target user has a null target_email');
select is((select actor_id from public.admin_audit_log where id = 'a0450000-0000-0000-0000-000000000002'),
  '00000000-0000-0000-0000-0000000000f1'::uuid, 'the entry of the deleted user keeps actor_id');
reset role;
select set_config('request.jwt.claims', '', true);

select * from finish();
rollback;
