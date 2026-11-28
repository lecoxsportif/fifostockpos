begin;
select plan(16);

-- Audit of a self-service password change (issue #71): the user_password_changed action and
-- the service-only function audit_password_changed. The file creates its own users (ids ending
-- in 0071) and asserts only on them.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000a71', 'admin71@example.com'),
  ('00000000-0000-0000-0000-000000000b71', 'buyer71@example.com'),
  ('00000000-0000-0000-0000-000000000c71', 'cashier71@example.com'),
  ('00000000-0000-0000-0000-000000000d71', 'inactive71@example.com'),
  ('00000000-0000-0000-0000-000000000e71', 'norole71@example.com');
update public.profiles set role = 'admin' where id::text ~ '-000000000a71$';
update public.profiles set role = 'buyer' where id::text ~ '-000000000b71$';
update public.profiles set role = 'cashier' where id::text ~ '-000000000c71$';
update public.profiles set role = 'cashier', active = false where id::text ~ '-000000000d71$';

create function pg_temp.u(c text) returns uuid language sql as
  $$ select ('00000000-0000-0000-0000-000000000' || c || '71')::uuid $$;

-- Runs a statement as a role and keeps it ('ok' or 'ERR:<state>').
create function pg_temp.run(db_role text, stmt text) returns text language plpgsql as $f$
declare res text;
begin
  execute format('set local role %I', db_role);
  begin
    execute stmt;
    res := 'ok';
  exception when others then
    res := 'ERR:' || sqlstate;
  end;
  execute 'reset role';
  return res;
end $f$;

-- The constraint accepts the action.
select lives_ok($$insert into public.audit_log (actor_id, action, target_type, target_id, after)
  values (gen_random_uuid(), 'user_password_changed', 'user', gen_random_uuid(), '{}')$$,
  'user_password_changed is an accepted action');

-- Who may execute it.
select is_empty($$ select r from unnest(array['public', 'anon', 'authenticated']) r
  where has_function_privilege(r, 'public.audit_password_changed(uuid)', 'execute') $$,
  'public, anon and authenticated cannot execute audit_password_changed');
select ok(has_function_privilege('service_role', 'public.audit_password_changed(uuid)', 'execute'),
  'service_role can execute audit_password_changed');
select is(pg_temp.run('authenticated', format('select public.audit_password_changed(%L)', pg_temp.u('a'))),
  'ERR:42501', 'an authenticated user cannot call it (not even for themselves)');
select is(pg_temp.run('anon', format('select public.audit_password_changed(%L)', pg_temp.u('a'))),
  'ERR:42501', 'anon cannot call it');

-- The entry, for each role.
select is(pg_temp.run('service_role', format('select public.audit_password_changed(%L)', pg_temp.u('a'))),
  'ok', 'service_role audits an Admin');
select is(pg_temp.run('service_role', format('select public.audit_password_changed(%L)', pg_temp.u('b'))),
  'ok', 'service_role audits a Buyer');
select is(pg_temp.run('service_role', format('select public.audit_password_changed(%L)', pg_temp.u('c'))),
  'ok', 'service_role audits a Cashier');
select is((select count(*)::int from public.audit_log
  where action = 'user_password_changed' and actor_id = pg_temp.u('a') and target_id = pg_temp.u('a')
    and target_type = 'user' and before is null and after = '{}'::jsonb),
  1, 'one entry: actor = target = the user, no before, empty after (no password, no e-mail)');
select is((select count(*)::int from public.audit_log
  where action = 'user_password_changed' and actor_id in (pg_temp.u('b'), pg_temp.u('c'))
    and actor_id = target_id),
  2, 'the Buyer and the Cashier have one entry each');

-- Refused: an inactive user, a user without a role, an unknown user, null.
select is(pg_temp.run('service_role', format('select public.audit_password_changed(%L)', pg_temp.u('d'))),
  'ERR:42501', 'an inactive user is refused');
select is(pg_temp.run('service_role', format('select public.audit_password_changed(%L)', pg_temp.u('e'))),
  'ERR:42501', 'a user without a role is refused');
select is(pg_temp.run('service_role', 'select public.audit_password_changed(gen_random_uuid())'),
  'ERR:42501', 'an unknown user is refused');
select is(pg_temp.run('service_role', 'select public.audit_password_changed(null)'),
  'ERR:42501', 'null is refused');
select is((select count(*)::int from public.audit_log
  where action = 'user_password_changed' and actor_id in (pg_temp.u('d'), pg_temp.u('e'))),
  0, 'the refused calls left no entry');

-- Append-only like the rest of the log.
select throws_ok(format($q$delete from public.audit_log where action = 'user_password_changed' and actor_id = %L$q$, pg_temp.u('a')),
  '23000', null, 'the entry cannot be deleted');

select * from finish();
rollback;
