-- Local replication role for the PowerSync Service (issue #22). LOCAL DEVELOPMENT ONLY.
-- Run by `pnpm powersync:start` as postgres: psql -U postgres -v ON_ERROR_STOP=1.
-- Safe to run again. The password below is fake and local. The publication itself is made by
-- the migration 20261114150000_powersync_publication.sql, not here.
do $$
begin
  -- The published local JWT secret is the marker of the local Supabase stack.
  if current_setting('app.settings.jwt_secret', true)
     is distinct from 'super-secret-jwt-token-with-at-least-32-characters-long' then
    raise exception 'setup.sql refuses to run: this is not the local Supabase stack';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'powersync_role') then
    create role powersync_role with login replication bypassrls
      password 'powersync-local-fake-password';
  else
    -- Attributes are set once at creation (postgres may not change them later); only the
    -- password is re-applied. The check script (pnpm test:powersync) asserts the attributes.
    alter role powersync_role with login password 'powersync-local-fake-password';
  end if;
end
$$;

-- Select on exactly the tables of the publication and nothing else.
revoke all on all tables in schema public from powersync_role;
revoke all on all sequences in schema public from powersync_role;
grant usage on schema public to powersync_role;
grant select on
  public.profiles,
  public.items,
  public.purchase_submissions,
  public.sales,
  public.sale_lines,
  public.refunds,
  public.shifts,
  public.item_price_state
to powersync_role;
