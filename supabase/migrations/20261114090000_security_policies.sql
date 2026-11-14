-- Role-based security (issue #16).
-- Every table and view in `public` is closed by grants plus row-level security. Admin,
-- Buyer and Cashier share the database role `authenticated`, so grants cannot tell them
-- apart: they grant the widest need of any role, and the policies (which read the app role
-- with current_app_role()) narrow it per role. The test security_matrix.test.sql proves
-- every cell and fails when a table, view or function is not listed there.
--
-- Not set, on purpose: FORCE ROW LEVEL SECURITY. The security definer functions (allocation,
-- flags, refund stock return, shift totals) and the two shift views run as the owner and rely
-- on the owner bypassing RLS; forcing it would break every sale.
--
-- sale_lines_before_insert (invoker) looks up the parent sale as the caller. With `sales`
-- readable only for own rows it finds nothing for another cashier's sale (an Admin can see
-- it, so for an Admin the trigger still raises first), so for everyone else the policy
-- sale_lines_insert_cashier is what rejects it (message: new row violates row-level
-- security policy for table "sale_lines"). The trigger is left unchanged.

-- Objects created later start closed. Default privileges are per creating role, so this
-- covers what `postgres` (the migration role) creates. `service_role` keeps its defaults.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
-- The PUBLIC default for functions is global, not per schema.
alter default privileges for role postgres revoke execute on functions from public;

-- Start from nothing on every table and view, then grant exactly what the matrix allows.
revoke all on table
  public.profiles, public.items, public.purchase_submissions, public.inventory_batches,
  public.sales, public.sale_lines, public.sale_line_allocations, public.sale_line_shortfalls,
  public.flags, public.refunds, public.refund_allocations, public.shifts,
  public.my_shifts, public.admin_shifts
  from public, anon, authenticated;

-- Reads: table-wide wherever granted; the policies decide the rows.
grant select on table
  public.profiles, public.items, public.purchase_submissions, public.inventory_batches,
  public.sales, public.sale_lines, public.sale_line_allocations, public.sale_line_shortfalls,
  public.flags, public.refunds, public.refund_allocations,
  public.my_shifts, public.admin_shifts
  to authenticated;
-- `shifts` is never readable: reads go through my_shifts and admin_shifts.

-- Writes. Clients must name columns: a partial insert grant makes `insert ... returning`
-- on the missing columns fail.
grant insert (id, name, barcode, unit, reorder_threshold, target_stock, active, created_by)
  on public.items to authenticated;
grant update (name, barcode, unit, reorder_threshold, target_stock, active)
  on public.items to authenticated;
grant insert (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id,
    captured_at, gps_latitude, gps_longitude)
  on public.purchase_submissions to authenticated;
grant insert (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
  on public.sales to authenticated;
grant insert (id, sale_id, item_id, quantity, charged_unit_price)
  on public.sale_lines to authenticated;
grant insert (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  on public.refunds to authenticated;
grant insert (id, opened_at, opening_float) on public.shifts to authenticated;

-- profiles: everyone reads their own row (so the app can learn it has no role or is
-- inactive); an active Admin reads all. profiles_select_own already exists (#6).
create policy profiles_select_admin on public.profiles
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');

-- items: Admin reads and writes; Buyer reads all (inactive too, so a barcode clash is
-- visible) and creates only a plain item of their own (#28); Cashier reads active items.
-- items has no owner trigger, so the insert policies reject a wrong created_by.
create policy items_select_admin on public.items
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy items_select_buyer on public.items
  for select to authenticated
  using ((select public.current_app_role()) = 'buyer');
create policy items_select_cashier on public.items
  for select to authenticated
  using ((select public.current_app_role()) = 'cashier' and active);

create policy items_insert_admin on public.items
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'admin'
    and (created_by is null or created_by = (select auth.uid()))
  );
create policy items_insert_buyer on public.items
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'buyer'
    and created_by = (select auth.uid())
    and active
    and reorder_threshold = 0
    and target_stock = 0
  );

create policy items_update_admin on public.items
  for update to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');

-- purchase_submissions: Buyer inserts (the existing trigger overwrites buyer_id with the
-- caller) and reads own; Admin reads all. Approving and rejecting are the functions (#10).
create policy purchase_submissions_select_admin on public.purchase_submissions
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy purchase_submissions_select_own on public.purchase_submissions
  for select to authenticated
  using ((select public.current_app_role()) = 'buyer' and buyer_id = (select auth.uid()));
create policy purchase_submissions_insert_buyer on public.purchase_submissions
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'buyer' and buyer_id = (select auth.uid())
  );

-- Admin-only reads: costs, prices, allocations and flags never reach Buyer or Cashier.
create policy inventory_batches_select_admin on public.inventory_batches
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy sale_line_allocations_select_admin on public.sale_line_allocations
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy sale_line_shortfalls_select_admin on public.sale_line_shortfalls
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy flags_select_admin on public.flags
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy refund_allocations_select_admin on public.refund_allocations
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');

-- sales and sale_lines: Cashier inserts and reads own; Admin reads all.
create policy sales_select_admin on public.sales
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy sales_select_own on public.sales
  for select to authenticated
  using ((select public.current_app_role()) = 'cashier' and cashier_id = (select auth.uid()));
create policy sales_insert_cashier on public.sales
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'cashier' and cashier_id = (select auth.uid())
  );

-- The subquery on sales is itself filtered by sales' own policies (own rows only).
create policy sale_lines_select_admin on public.sale_lines
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy sale_lines_select_own on public.sale_lines
  for select to authenticated
  using (
    (select public.current_app_role()) = 'cashier'
    and exists (
      select 1 from public.sales s
      where s.id = sale_lines.sale_id and s.cashier_id = (select auth.uid())
    )
  );
create policy sale_lines_insert_cashier on public.sale_lines
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'cashier'
    and exists (
      select 1 from public.sales s
      where s.id = sale_lines.sale_id and s.cashier_id = (select auth.uid())
    )
  );

-- refunds: Admin may refund any line (#14); a Cashier only a line of their own sale.
-- refunds_before_insert (security definer) rejects another cashier's line with its own
-- message before the policy is checked, and overwrites cashier_id with the caller.
create policy refunds_select_admin on public.refunds
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');
create policy refunds_select_own on public.refunds
  for select to authenticated
  using ((select public.current_app_role()) = 'cashier' and cashier_id = (select auth.uid()));
create policy refunds_insert_admin on public.refunds
  for insert to authenticated
  with check ((select public.current_app_role()) = 'admin');
create policy refunds_insert_cashier on public.refunds
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'cashier'
    and cashier_id = (select auth.uid())
    and exists (
      select 1
      from public.sale_lines sl
      join public.sales s on s.id = sl.sale_id
      where sl.id = refunds.sale_line_id and s.cashier_id = (select auth.uid())
    )
  );

-- shifts: a Cashier opens their own shift (columns id, opened_at, opening_float only; the
-- trigger sets cashier_id). No select, no update: closing is close_shift.
create policy shifts_insert_cashier on public.shifts
  for insert to authenticated
  with check (
    (select public.current_app_role()) = 'cashier' and cashier_id = (select auth.uid())
  );

-- Functions. Trigger functions and internal helpers already had execute revoked from
-- public, anon and authenticated by the migrations that created them. Restate it for the
-- whole schema so the end state is visible in one place; the callable ones are granted back.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.approve_submission(uuid, numeric),
  public.reject_submission(uuid, text),
  public.resolve_flag(uuid, text),
  public.recalculate_shift(uuid),
  public.close_shift(uuid, numeric)
  to authenticated;
grant execute on function public.current_app_role() to anon, authenticated;
