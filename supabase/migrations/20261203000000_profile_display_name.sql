-- Staff names (issue #168).
-- profiles.display_name is typed by an Admin; it is never copied from auth.users. Null means
-- "no name": the apps then show the short id. Existing users stay null (no safe source).
-- Reads are unchanged: an active Admin through profiles_select_admin, a user their own row
-- through profiles_select_own. No API role gets an update grant on profiles; the name is
-- written only by admin_set_user_display_name, called by the Edge Function `admin-users`
-- with the service key (p_actor comes from the verified token). A rename is not audited (#256).

alter table public.profiles add column display_name text;

-- Not blank after trimming, at most 80 characters, no control characters (line breaks
-- included, and the Unicode line and paragraph separators). Not unique: two staff may share a first name.
alter table public.profiles add constraint profiles_display_name_valid check (
  display_name is null or (
    btrim(display_name) <> ''
    and char_length(display_name) <= 80
    and display_name !~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029]'
  )
);

create function public.admin_set_user_display_name(p_actor uuid, p_target uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_name text := nullif(btrim(p_name), '');
begin
  -- Lock the actor and the target, in id order.
  perform 1 from public.profiles p
  where p.id = p_target or p.id = p_actor
  order by p.id for update;

  if not exists (select 1 from public.profiles p
    where p.id = p_actor and p.role = 'admin' and p.active) then
    raise exception 'only an active admin can manage users' using errcode = '42501';
  end if;
  select to_jsonb(p) into v_before from public.profiles p where p.id = p_target;
  if v_before is null then
    raise exception 'user % not found', p_target using errcode = 'P0002';
  end if;

  update public.profiles set display_name = v_name
  where id = p_target and display_name is distinct from v_name;

  select to_jsonb(p) into v_after from public.profiles p where p.id = p_target;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

revoke all on function public.admin_set_user_display_name(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_user_display_name(uuid, uuid, text) to service_role;
