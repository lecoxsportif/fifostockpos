-- TEMPLATE: replication role of the PowerSync Service for the PRODUCTION Supabase project (#47).
-- This is NOT powersync/setup.sql. That file is for the local stack only and refuses to run
-- anywhere else. Nothing runs this file automatically.
--
-- How to use (owner, once; see _docs/deploy.md, "PowerSync in production"):
--   1. Generate a long random password and keep it in the password manager.
--   2. Copy this file to a scratch location, replace the placeholder below with that password,
--      run it in the production SQL editor as the postgres role, then discard the copy.
--      Never commit the edited copy.
--   3. The publication `powersync` already exists: it is created by the migration
--      20261114150000_powersync_publication.sql.
--
-- The role has REPLICATION (to read the logical replication stream) and BYPASSRLS (the sync
-- config, not row-level security, decides what a phone receives), and select on exactly the
-- tables of the publication and nothing else.

create role powersync_role with login replication bypassrls
  password '<PASTE-GENERATED-PASSWORD-HERE>';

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

-- Check afterwards (expect: one row, true, true; and exactly the eight tables above):
--   select rolreplication, rolbypassrls from pg_roles where rolname = 'powersync_role';
--   select table_name from information_schema.role_table_grants
--     where grantee = 'powersync_role' and privilege_type = 'SELECT' order by 1;
