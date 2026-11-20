# Backup and restore

How production data is backed up, how a backup is restored into a separate scratch project, and how to check the result. The drill itself is done by the owner (issue #186); this file only describes it. Never restore over the production project to "try it".

Marks used below: a command with no mark was run against the local stack. A command marked **Not verified locally, owner to verify** needs a real hosted project, which no agent may touch.

## Backups (decision D1)

- Daily backups need a paid Supabase plan; the free plan has none. The recommendation is Pro. Point-in-time recovery is an extra, only if wanted (extra cost). Confirm the plan and that backups show up under Dashboard > Database > Backups. **Not verified locally, owner to verify.**
- A backup holds the database (tables, data, the `auth` and `storage` schemas' rows). It does **not** hold the files in Storage (purchase photos): those are kept by Supabase separately from the database. Say so in the drill result and decide whether photos need their own copy.

## Which way to restore

Restore into a **separate scratch project**, created for the drill and deleted afterwards. The documented way is dump and load, because it is the same on every plan and never touches production:

1. Download the daily backup from Dashboard > Database > Backups (or, if the owner prefers and the plan offers it, use the dashboard's "restore to a new project"; write down which way was used in the log below).
2. Create the scratch project. Note its database connection string and keep it in the shell only, not in a file in the repository.
3. Load the backup into it:

   ```
   pg_restore --no-owner --no-privileges --clean --if-exists --dbname "<scratch-connection-string>" <backup-file>
   ```

   For a plain SQL backup use `psql "<scratch-connection-string>" -f <backup-file>` instead. **Not verified locally, owner to verify.** Errors about objects owned by Supabase system roles are expected; errors about tables in `public` are not.

## Check the restore

Run these against the scratch project.

1. **Row counts** of the main tables. Compare them with the same query on production at about the time of the backup (they will not be identical if the shop kept trading; they must be of the same size and none may be zero unless it is zero in production). The query was run on the local stack:

   ```sql
   select 'profiles' as table_name, count(*) from public.profiles
   union all select 'items', count(*) from public.items
   union all select 'purchase_submissions', count(*) from public.purchase_submissions
   union all select 'inventory_batches', count(*) from public.inventory_batches
   union all select 'sales', count(*) from public.sales
   union all select 'sale_lines', count(*) from public.sale_lines
   union all select 'refunds', count(*) from public.refunds
   union all select 'shifts', count(*) from public.shifts
   union all select 'stock_adjustments', count(*) from public.stock_adjustments
   union all select 'flags', count(*) from public.flags
   union all select 'audit_log', count(*) from public.audit_log
   order by 1;
   ```

2. **A sign-in.** The Admin signs in to the scratch project with their usual password, using its URL and anon key:

   ```
   curl -s -X POST "<scratch-url>/auth/v1/token?grant_type=password" -H "apikey: <scratch-anon-key>" -H "content-type: application/json" -d '{"email":"<admin-email>","password":"<admin-password>"}'
   ```

   Expect an `access_token` in the answer. **Not verified locally, owner to verify** against a restored project (the same call was used locally against the local stack in `_docs/deploy.md`).

3. **The audit log.** The newest entries should be the last Admin actions before the backup:

   ```sql
   select created_at, action, target_type from public.audit_log order by created_at desc, id desc limit 10;
   ```

   The entries must be there and unchanged (the log is append-only).

## Afterwards

Delete the scratch project, then fill in a row in the log below. A drill that fails is also a row: write what failed and open an issue.

## Restore drill log

Filled in by the owner when the drill from #186 is done. Empty until then.

| Date | Backup (date and plan) | Result | Who |
| ---- | ---------------------- | ------ | --- |
|      |                        |        |     |
