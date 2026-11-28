-- Audit of a self-service password change (issue #71).
-- The user changes their own password through the change-password Edge Function, which calls
-- this function with the service key BEFORE it changes the password: if the entry cannot be
-- written, the password is not changed. The entry is actor = target = the user, `before` is
-- null and `after` is an empty object: never a password, a hash or an e-mail.

alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'submission_approved', 'submission_rejected', 'stock_adjusted', 'flag_resolved',
  'user_created', 'user_role_changed', 'user_deactivated', 'user_reactivated',
  'items_merged',
  'item_created', 'item_updated', 'item_deactivated', 'item_reactivated',
  'user_password_changed'));

-- Only an active user with a role may be audited as changing a password (42501 otherwise).
create function public.audit_password_changed(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null or not exists (
    select 1 from public.profiles p
    where p.id = p_user and p.active and p.role is not null) then
    raise exception 'only an active user can change a password' using errcode = '42501';
  end if;
  perform public.audit_write(p_user, 'user_password_changed', 'user', p_user, null, '{}'::jsonb);
end;
$$;

revoke all on function public.audit_password_changed(uuid) from public, anon, authenticated;
grant execute on function public.audit_password_changed(uuid) to service_role;
