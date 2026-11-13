-- User profiles and roles (issue #6).
-- Every signed-in user has one profile; a user without a role can do nothing.

create type public.app_role as enum ('admin', 'buyer', 'cashier');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role public.app_role,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Roles are assigned only by the service key (Edge Function, #44), never by clients.
alter table public.profiles enable row level security;

revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

-- Returns the caller's role, or null when not signed in, no profile,
-- no role, or inactive. security definer so policies can use it without
-- recursing into profiles' own RLS.
create function public.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles p
  where p.id = (select auth.uid())
    and p.active
$$;

revoke all on function public.current_app_role() from public;
grant execute on function public.current_app_role() to anon, authenticated;

-- A new auth user gets a profile with a null role.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
