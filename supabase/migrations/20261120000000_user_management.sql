-- User management (issue #44).
-- The only code that changes profiles.role or profiles.active are these three functions.
-- They are called by the Edge Function `admin-users` with the service key (service_role),
-- which passes the caller's id as p_actor (taken from the verified token, never from the
-- request body). Each function:
--   1. locks the Admin profile rows (and the target's), always in id order, so two Admins
--      that change each other at the same moment queue up instead of interleaving;
--   2. checks that p_actor is an active Admin (42501), the target exists (P0002), the self
--      rule (UM001) and the last-Admin rule (UM002);
--   3. changes the row only when the value differs, and returns the profile as it was and
--      as it is: {"before": {...}, "after": {...}}.
-- Issue #45 adds its audit_log insert inside these functions, in the same transaction.
-- Custom SQLSTATEs: UM001 = cannot modify self, UM002 = last active Admin.
-- No API role has an update grant on profiles; that does not change.

create function public.admin_assign_new_user(p_actor uuid, p_target uuid, p_role public.app_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  -- Lock the Admin rows and the target, in id order.
  perform 1 from public.profiles p
  where p.role = 'admin' or p.id = p_target or p.id = p_actor
  order by p.id for update;

  if not exists (select 1 from public.profiles p
    where p.id = p_actor and p.role = 'admin' and p.active) then
    raise exception 'only an active admin can manage users' using errcode = '42501';
  end if;
  if p_role is null then
    raise exception 'role is required' using errcode = '22004';
  end if;
  select to_jsonb(p) into v_before from public.profiles p where p.id = p_target;
  if v_before is null then
    raise exception 'user % not found', p_target using errcode = 'P0002';
  end if;
  if p_target = p_actor then
    raise exception 'you cannot change your own role or deactivate yourself' using errcode = 'UM001';
  end if;

  update public.profiles set role = p_role
  where id = p_target and role is distinct from p_role;

  if not exists (select 1 from public.profiles p where p.role = 'admin' and p.active) then
    raise exception 'the last active admin cannot be changed' using errcode = 'UM002';
  end if;
  select to_jsonb(p) into v_after from public.profiles p where p.id = p_target;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

create function public.admin_set_user_role(p_actor uuid, p_target uuid, p_role public.app_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  perform 1 from public.profiles p
  where p.role = 'admin' or p.id = p_target or p.id = p_actor
  order by p.id for update;

  if not exists (select 1 from public.profiles p
    where p.id = p_actor and p.role = 'admin' and p.active) then
    raise exception 'only an active admin can manage users' using errcode = '42501';
  end if;
  if p_role is null then
    raise exception 'role is required' using errcode = '22004';
  end if;
  select to_jsonb(p) into v_before from public.profiles p where p.id = p_target;
  if v_before is null then
    raise exception 'user % not found', p_target using errcode = 'P0002';
  end if;
  if p_target = p_actor and (v_before ->> 'role') is distinct from p_role::text then
    raise exception 'you cannot change your own role or deactivate yourself' using errcode = 'UM001';
  end if;

  update public.profiles set role = p_role
  where id = p_target and role is distinct from p_role;

  if not exists (select 1 from public.profiles p where p.role = 'admin' and p.active) then
    raise exception 'the last active admin cannot be changed' using errcode = 'UM002';
  end if;
  select to_jsonb(p) into v_after from public.profiles p where p.id = p_target;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

create function public.admin_set_user_active(p_actor uuid, p_target uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  perform 1 from public.profiles p
  where p.role = 'admin' or p.id = p_target or p.id = p_actor
  order by p.id for update;

  if not exists (select 1 from public.profiles p
    where p.id = p_actor and p.role = 'admin' and p.active) then
    raise exception 'only an active admin can manage users' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception 'active is required' using errcode = '22004';
  end if;
  select to_jsonb(p) into v_before from public.profiles p where p.id = p_target;
  if v_before is null then
    raise exception 'user % not found', p_target using errcode = 'P0002';
  end if;
  if p_target = p_actor and (v_before ->> 'active')::boolean is distinct from p_active then
    raise exception 'you cannot change your own role or deactivate yourself' using errcode = 'UM001';
  end if;

  update public.profiles set active = p_active
  where id = p_target and active is distinct from p_active;

  if not exists (select 1 from public.profiles p where p.role = 'admin' and p.active) then
    raise exception 'the last active admin cannot be changed' using errcode = 'UM002';
  end if;
  select to_jsonb(p) into v_after from public.profiles p where p.id = p_target;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

-- Only the service key (the Edge Function) may call them.
revoke all on function public.admin_assign_new_user(uuid, uuid, public.app_role) from public, anon, authenticated;
revoke all on function public.admin_set_user_role(uuid, uuid, public.app_role) from public, anon, authenticated;
revoke all on function public.admin_set_user_active(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.admin_assign_new_user(uuid, uuid, public.app_role) to service_role;
grant execute on function public.admin_set_user_role(uuid, uuid, public.app_role) to service_role;
grant execute on function public.admin_set_user_active(uuid, uuid, boolean) to service_role;
