begin;
select plan(46);

-- Fixtures. a1 active Admin, a3 inactive Admin, b1 Buyer, c1 Cashier, d1 no role, e1 no role.
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000' || c)::uuid, c || '@example.com'
from unnest(array['a1', 'a3', 'b1', 'c1', 'd1', 'e1']) c;
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[13]$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b1$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';
update public.profiles set active = false where id::text ~ '-0000000000a3$';


-- Column
select col_is_null('public', 'profiles', 'display_name', 'display_name is nullable');
select is((select count(*)::int from public.profiles where id::text ~ '-0000000000[a-e][0-9]$' and display_name is not null),
  0, 'new profiles have a null name');

-- Check constraint (as the owner; the constraint does not depend on the role)
select throws_ok($$update public.profiles set display_name = '' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, 'empty name rejected');
select throws_ok($$update public.profiles set display_name = '   ' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, 'blank name rejected');
select throws_ok($$update public.profiles set display_name = repeat('a', 81) where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, '81 characters rejected');
select throws_ok($$update public.profiles set display_name = E'Ama\nMensah' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, 'line break rejected');
select throws_ok($$update public.profiles set display_name = E'Ama\tMensah' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, 'tab rejected');
select throws_ok($$update public.profiles set display_name = 'Ama' || chr(8232) || 'Mensah' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '23514', null, 'Unicode line separator rejected');
select lives_ok($$update public.profiles set display_name = repeat('a', 80) where id = '00000000-0000-0000-0000-0000000000d1'$$,
  '80 characters accepted');
select lives_ok($$update public.profiles set display_name = 'Kwame Mensah-Ødegård' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  'accents accepted');
select lives_ok($$update public.profiles set display_name = 'K' where id = '00000000-0000-0000-0000-0000000000d1'$$,
  'one character accepted');
update public.profiles set display_name = null where id = '00000000-0000-0000-0000-0000000000d1';

-- The function, as service_role
set local role service_role;
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, '  Ama  ') -> 'after' ->> 'display_name'),
  'Ama', 'Admin sets the name, trimmed');
select is((select display_name from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'), 'Ama', 'the stored name is trimmed');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, 'Kofi') -> 'before' ->> 'display_name'),
  'Ama', 'returns the before value');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, 'Kofi') -> 'after' ->> 'display_name'),
  'Kofi', 'same value again: after is the value');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, 'Kofi') -> 'before' ->> 'display_name'),
  'Kofi', 'same value again: before equals after');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, 'Ama O''Neil') -> 'after' ->> 'display_name'),
  'Ama O''Neil', 'apostrophe kept');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, null) -> 'after' -> 'display_name'),
  'null'::jsonb, 'null clears the name');
select is((select display_name from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'), null, 'the name is null after clearing with null');
select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, 'Yaw');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000d1'::uuid, '   ') -> 'after' -> 'display_name'),
  'null'::jsonb, 'a blank string clears the name');
select is((select display_name from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'), null, 'the name is null after clearing with spaces');
select is((public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000a1'::uuid, 'Efua') -> 'after' ->> 'display_name'),
  'Efua', 'an Admin may rename themselves');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', repeat('a', 81))$$,
  '23514', null, 'the function does not store an 81-character name');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', E'a\nb')$$,
  '23514', null, 'the function does not store a name with a line break');
reset role;

-- A value that does not differ does not touch the row (xmin stays)
create temp table x1 as select xmin::text as x from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'::uuid;
set local role service_role;
select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000a1'::uuid, 'Efua');
reset role;
select is((select xmin::text from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'::uuid), (select x from x1),
  'renaming to the same value does not update the row');

-- Bad actors: 42501 and nothing changes
set local role service_role;
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'inactive Admin refused');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'Buyer refused');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'Cashier refused');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'user without a role refused');
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f9', 'X')$$,
  'P0002', null, 'unknown target');
select is((select display_name from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'), null, 'the name is unchanged after the refusals');
reset role;

-- Execute grants
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'authenticated cannot execute it');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.admin_set_user_display_name('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', 'X')$$,
  '42501', null, 'anon cannot execute it');
reset role;

-- Reads, per role
update public.profiles set display_name = 'Name ' || right(id::text, 2) where id::text ~ '-0000000000[a-e][0-9]$';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select is((select count(display_name)::int from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 6, 'active Admin reads every name');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select is((select count(*)::int from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 1, 'Buyer sees one row');
select is((select display_name from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 'Name b1', 'Buyer reads their own name only');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select is((select count(*)::int from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 1, 'Cashier sees one row');
select is((select display_name from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 'Name c1', 'Cashier reads their own name only');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
select is((select array_agg(display_name) from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), array['Name a3'], 'inactive Admin sees only their own row');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select is((select count(*)::int from public.profiles where id::text ~ '-0000000000[a-e][0-9]$'), 1, 'user without a role sees only their own row');

-- Direct updates: no grant
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$update public.profiles set display_name = 'X'$$, '42501', null, 'Admin cannot update display_name directly');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$update public.profiles set display_name = 'X'$$, '42501', null, 'Buyer cannot update display_name directly');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$update public.profiles set display_name = 'X'$$, '42501', null, 'Cashier cannot update display_name directly');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$update public.profiles set display_name = 'X'$$, '42501', null, 'anon cannot update display_name directly');
select throws_ok($$select display_name from public.profiles$$, '42501', null, 'anon cannot read display_name');
reset role;

-- Deleting the auth user deletes the profile
delete from auth.users where id = '00000000-0000-0000-0000-0000000000d1'::uuid;
select is((select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-0000000000d1'::uuid), 0, 'deleting the auth user deletes the profile');

select * from finish();
rollback;
