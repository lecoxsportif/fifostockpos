begin;
select plan(22);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com'),
  ('00000000-0000-0000-0000-0000000000e1', 'inactive@example.com'),
  ('00000000-0000-0000-0000-0000000000f1', 'noprofile@example.com'),
  ('00000000-0000-0000-0000-000000000011', 'doomed@example.com');

-- Schema and trigger
select has_table('public', 'profiles', 'profiles table exists');
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'),
  1, 'creating an auth user creates a profile row');
select is(
  (select role::text from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'),
  null, 'new user has a null role');
select is(
  (select active from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'),
  true, 'new profile is active by default');

-- Constraints
select throws_ok(
  $$insert into public.profiles (id) values ('00000000-0000-0000-0000-0000000000d1')$$,
  '23505', null, 'a second profile for the same user is rejected');
select throws_ok(
  $$update public.profiles set role = 'superuser' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '22P02', null, 'a role outside the enum is rejected');

-- Assign roles
update public.profiles set role = 'admin'   where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer'   where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
update public.profiles set role = 'cashier', active = false where id = '00000000-0000-0000-0000-0000000000e1';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000f1';

-- current_app_role()
set local role authenticated;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select is(public.current_app_role()::text, 'admin', 'admin gets admin');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select is(public.current_app_role()::text, 'buyer', 'buyer gets buyer');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select is(public.current_app_role()::text, 'cashier', 'cashier gets cashier');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select is(public.current_app_role()::text, null, 'user with no role gets null');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select is(public.current_app_role()::text, null, 'inactive user gets null');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);
select is(public.current_app_role()::text, null, 'user with no profile gets null');

reset role;
set local role anon;
select set_config('request.jwt.claims', '', true);
select is(public.current_app_role()::text, null, 'anonymous caller gets null');

-- Reading profiles
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);

select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-0000000000c1'),
  1, 'user can read their own profile');
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'),
  0, 'user cannot read another user''s profile');
select is(
  (select count(*)::int from public.profiles),
  1, 'user sees only their own profile');

-- Self-escalation
select throws_ok(
  $$update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000c1'$$,
  '42501', null, 'user cannot change their own role');
select throws_ok(
  $$update public.profiles set active = false where id = '00000000-0000-0000-0000-0000000000c1'$$,
  '42501', null, 'user cannot change their own active flag');

reset role;
select is(
  (select role::text from public.profiles where id = '00000000-0000-0000-0000-0000000000c1'),
  'cashier', 'role is unchanged after the escalation attempt');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok(
  $$delete from public.profiles where id = '00000000-0000-0000-0000-0000000000c1'$$,
  '42501', null, 'user cannot delete their own profile');

reset role;
set local role anon;
select throws_ok(
  $$select * from public.profiles$$,
  '42501', null, 'anonymous caller cannot read profiles');

-- Cascade
reset role;
delete from auth.users where id = '00000000-0000-0000-0000-000000000011';
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-000000000011'),
  0, 'deleting the auth user deletes the profile');

select * from finish();
rollback;
