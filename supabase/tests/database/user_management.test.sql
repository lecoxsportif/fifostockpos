begin;
select plan(60);

-- Fixtures. a1, a2 active Admins; a3 inactive Admin; b1 Buyer; c1 Cashier; d1 no role;
-- e1 inactive, no role. Profiles are made by the trigger.
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000' || c)::uuid, c || '@example.com'
from unnest(array['a1', 'a2', 'a3', 'b1', 'c1', 'd1', 'e1']) c;
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[123]$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b1$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';
update public.profiles set active = false where id::text ~ '-0000000000(a3|e1)$';

-- Helpers in a schema every role can use (pg_temp is not callable by the test roles).
create function pg_temp.id(c text) returns uuid language sql as
  $$ select ('00000000-0000-0000-0000-0000000000' || c)::uuid $$;
create function pg_temp.role_of(c text) returns text language sql as
  $$ select role::text from public.profiles where id = pg_temp.id(c) $$;
create function pg_temp.active_of(c text) returns boolean language sql as
  $$ select active from public.profiles where id = pg_temp.id(c) $$;
create function pg_temp.admins() returns int language sql as
  $$ select count(*)::int from public.profiles where role = 'admin' and active
    and id::text ~ '-0000000000[a-e][0-9]$' $$;

-- Execute denial: Admin, Buyer, Cashier and anon each get 42501 for all three functions.
-- The statements use literal ids because the denied roles cannot call pg_temp helpers.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$select public.admin_assign_new_user('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Admin cannot execute admin_assign_new_user');
select throws_ok($$select public.admin_set_user_role('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Admin cannot execute admin_set_user_role');
select throws_ok($$select public.admin_set_user_active('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', false)$$,
  '42501', null, 'Admin cannot execute admin_set_user_active');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$select public.admin_assign_new_user('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Buyer cannot execute admin_assign_new_user');
select throws_ok($$select public.admin_set_user_role('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Buyer cannot execute admin_set_user_role');
select throws_ok($$select public.admin_set_user_active('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', false)$$,
  '42501', null, 'Buyer cannot execute admin_set_user_active');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$select public.admin_assign_new_user('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Cashier cannot execute admin_assign_new_user');
select throws_ok($$select public.admin_set_user_role('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'Cashier cannot execute admin_set_user_role');
select throws_ok($$select public.admin_set_user_active('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', false)$$,
  '42501', null, 'Cashier cannot execute admin_set_user_active');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.admin_assign_new_user('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'anon cannot execute admin_assign_new_user');
select throws_ok($$select public.admin_set_user_role('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'buyer')$$,
  '42501', null, 'anon cannot execute admin_set_user_role');
select throws_ok($$select public.admin_set_user_active('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', false)$$,
  '42501', null, 'anon cannot execute admin_set_user_active');
reset role;

select is((select count(*)::int from information_schema.role_routine_grants
  where specific_schema = 'public'
    and routine_name in ('admin_assign_new_user', 'admin_set_user_role', 'admin_set_user_active')
    and grantee in ('PUBLIC', 'anon', 'authenticated') and privilege_type = 'EXECUTE'),
  0, 'no execute grant for public, anon or authenticated on the three functions');
select is((select count(*)::int from information_schema.role_routine_grants
  where specific_schema = 'public'
    and routine_name in ('admin_assign_new_user', 'admin_set_user_role', 'admin_set_user_active')
    and grantee = 'service_role' and privilege_type = 'EXECUTE'),
  3, 'service_role can execute the three functions');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in ('admin_assign_new_user', 'admin_set_user_role', 'admin_set_user_active')
    and p.prosecdef and p.proconfig @> array['search_path=""']),
  3, 'all three are security definer with an empty search_path');
select is((select count(*)::int from information_schema.role_table_grants
  where table_schema = 'public' and table_name = 'profiles' and privilege_type = 'UPDATE'
    and grantee in ('PUBLIC', 'anon', 'authenticated')),
  0, 'no API role has an update grant on profiles');

-- Actor checks. Nothing changes and the invariant holds afterwards.
select throws_ok($$select public.admin_set_user_role(pg_temp.id('b1'), pg_temp.id('c1'), 'admin')$$,
  '42501', null, 'a Buyer actor is refused');
select throws_ok($$select public.admin_set_user_role(pg_temp.id('c1'), pg_temp.id('c1'), 'admin')$$,
  '42501', null, 'a Cashier actor is refused');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('d1'), pg_temp.id('c1'), false)$$,
  '42501', null, 'an actor without a role is refused');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a3'), pg_temp.id('c1'), false)$$,
  '42501', null, 'an inactive Admin actor is refused');
select throws_ok($$select public.admin_assign_new_user(gen_random_uuid(), pg_temp.id('d1'), 'buyer')$$,
  '42501', null, 'an unknown actor is refused');
select is(pg_temp.role_of('c1') || pg_temp.active_of('c1')::text, 'cashiertrue',
  'nothing changed after the refused calls');
select cmp_ok(pg_temp.admins(), '>=', 1, 'invariant: an active Admin exists (actor checks)');

-- Unknown target
select throws_ok($$select public.admin_set_user_role(pg_temp.id('a1'), gen_random_uuid(), 'buyer')$$,
  'P0002', null, 'set_role: unknown target');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a1'), gen_random_uuid(), false)$$,
  'P0002', null, 'set_active: unknown target');
select throws_ok($$select public.admin_assign_new_user(pg_temp.id('a1'), gen_random_uuid(), 'buyer')$$,
  'P0002', null, 'assign: unknown target');

-- admin_assign_new_user: before and after
select is(public.admin_assign_new_user(pg_temp.id('a1'), pg_temp.id('d1'), 'cashier') #>> '{before,role}', null,
  'assign: before.role is null');
select is(pg_temp.role_of('d1'), 'cashier', 'assign: the role is set');
select is(public.admin_assign_new_user(pg_temp.id('a1'), pg_temp.id('d1'), 'cashier') #>> '{after,role}', 'cashier',
  'assign: after.role is the new role (also when repeated)');
select throws_ok($$select public.admin_assign_new_user(pg_temp.id('a1'), pg_temp.id('a1'), 'buyer')$$,
  'UM001', null, 'assign: the actor cannot assign themselves');
select throws_ok($$select public.admin_assign_new_user(pg_temp.id('a1'), pg_temp.id('b1'), null)$$,
  '22004', null, 'assign: a null role is refused');

-- admin_set_user_role: before and after, both values checked
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'cashier') #>> '{before,role}', 'buyer',
  'set_role: before.role is the old role');
select is(pg_temp.role_of('b1'), 'cashier', 'set_role: the role changed');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'buyer') #>> '{before,role}', 'cashier',
  'set_role: before.role (second change)');
select is(pg_temp.role_of('b1'), 'buyer', 'set_role: after the second change');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'admin') #>> '{after,role}', 'admin',
  'set_role: after.role is the new role');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'buyer') #>> '{after,role}', 'buyer',
  'set_role: back to Buyer');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'buyer') ->> 'before',
  public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), 'buyer') ->> 'after',
  'set_role: the role the user already has changes nothing (before equals after)');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('a1'), 'admin') #>> '{after,role}', 'admin',
  'set_role: your own current role is a no-op, not an error');
select throws_ok($$select public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('b1'), null)$$,
  '22004', null, 'set_role: a null role is refused');

-- admin_set_user_active
select is(public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('b1'), false) #>> '{before,active}', 'true',
  'set_active: before.active');
select is(pg_temp.active_of('b1'), false, 'set_active: deactivated');
select is(public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('b1'), true) #>> '{before,active}', 'false',
  'set_active: reactivation, before.active is false');
select is(pg_temp.active_of('b1'), true, 'set_active: reactivated');
select is(public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('d1'), false) #>> '{after,role}', 'cashier',
  'set_active: works on a user and leaves the role alone');
select is(public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('e1'), false) ->> 'before',
  public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('e1'), false) ->> 'after',
  'set_active: the value the user already has changes nothing');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('b1'), null)$$,
  '22004', null, 'set_active: a null value is refused');
select cmp_ok(pg_temp.admins(), '>=', 1, 'invariant: an active Admin exists (role and active cases)');

-- Self rule
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('a1'), false)$$,
  'UM001', null, 'self deactivate is refused');
select throws_ok($$select public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('a1'), 'buyer')$$,
  'UM001', null, 'self demote is refused');
select is(pg_temp.role_of('a1') || pg_temp.active_of('a1')::text, 'admintrue', 'self rule: nothing changed');
select is(public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('a2'), false) #>> '{after,active}', 'false',
  'with Admins A1 and A2 active, A1 deactivates A2 (allowed)');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('a1'), false)$$,
  'UM001', null, 'afterwards A1 deactivating A1 is still refused');
select cmp_ok(pg_temp.admins(), '>=', 1, 'invariant: an active Admin exists (self rule cases)');
select is(public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('a3'), 'buyer') #>> '{after,role}', 'buyer',
  'demoting an Admin who is already inactive is allowed');
select cmp_ok(pg_temp.admins(), '>=', 1, 'invariant: an active Admin exists (inactive Admin demoted)');

-- Last-Admin rule. The explicit check cannot be reached through the functions (the actor is
-- an active Admin who cannot change themselves), so the invariant is proved at the end: A1 is
-- the only active Admin, and every way for A1 to remove the last one is refused.
select is((select count(*)::int from public.profiles where role = 'admin' and active and id::text ~ '-0000000000a[0-9]$'), 1, 'A1 is the only active Admin of the fixtures');
select throws_ok($$select public.admin_set_user_role(pg_temp.id('a1'), pg_temp.id('a1'), 'cashier')$$,
  'UM001', null, 'the last fixture Admin cannot demote themselves');
select throws_ok($$select public.admin_set_user_active(pg_temp.id('a1'), pg_temp.id('a1'), false)$$,
  'UM001', null, 'the last fixture Admin cannot deactivate themselves');
select cmp_ok(pg_temp.admins(), '>=', 1, 'invariant: an active Admin exists (end)');

select * from finish();
rollback;
