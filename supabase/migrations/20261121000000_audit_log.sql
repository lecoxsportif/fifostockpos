-- Audit log of Admin actions (issue #45).
-- A permanent record of every sensitive Admin action, written by the database in the same
-- transaction as the action: if the audit insert fails, the action fails with it.
-- audit_log has no foreign keys: a deleted user, or the rollback cleanup of the admin-users
-- Edge Function, must never be blocked or erased by the log. It is not synced to devices.

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  action text not null,
  target_type text not null,
  target_id uuid not null,
  -- null when nothing existed before
  before jsonb,
  after jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint audit_log_action_check check (action in (
    'submission_approved', 'submission_rejected', 'stock_adjusted', 'flag_resolved',
    'user_created', 'user_role_changed', 'user_deactivated', 'user_reactivated'))
);

create index audit_log_created_at_id_idx on public.audit_log (created_at desc, id desc);
create index audit_log_action_created_at_id_idx on public.audit_log (action, created_at desc, id desc);

-- Append-only, like stock_adjustments (#11): reuse prevent_sales_change, which reports
-- '<table> is append-only' with 23000. `enable always` so the triggers also fire under
-- session_replication_role = replica.
create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function public.prevent_sales_change();
create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.prevent_sales_change();
alter table public.audit_log enable always trigger audit_log_append_only;
alter table public.audit_log enable always trigger audit_log_no_truncate;

-- Access (#16 pattern): only an active Admin reads; nobody on authenticated writes directly.
alter table public.audit_log enable row level security;
revoke all on table public.audit_log from public, anon, authenticated;
grant select on table public.audit_log to authenticated;
create policy audit_log_select_admin on public.audit_log
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');

-- The only code path that inserts. Callable by nobody but the owner (and the functions
-- below, which run as the owner).
create function public.audit_write(
  p_actor uuid, p_action text, p_target_type text, p_target_id uuid, p_before jsonb, p_after jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (actor_id, action, target_type, target_id, before, after, created_at)
  values (p_actor, p_action, p_target_type, p_target_id, p_before, p_after, clock_timestamp());
end;
$$;

revoke all on function public.audit_write(uuid, text, text, uuid, jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- What the mobile Audit screen reads: the log plus the e-mail of the actor and, for a user
-- target, of the target. It runs as the owner (it reads auth.users), so the Admin check is
-- inside it. LEFT JOINs keep an entry whose user was deleted (null e-mail).
create view public.admin_audit_log with (security_barrier = true) as
  select a.id, a.actor_id, a.action, a.target_type, a.target_id, a.before, a.after, a.created_at,
    u.email::text as actor_email,
    t.email::text as target_email
  from public.audit_log a
  left join auth.users u on u.id = a.actor_id
  left join auth.users t on t.id = a.target_id and a.target_type = 'user'
  where public.current_app_role() = 'admin';

revoke all on table public.admin_audit_log from public, anon, authenticated;
grant select on public.admin_audit_log to authenticated;

-- ---------------------------------------------------------------------------------------
-- The seven hooks: same names, arguments, return types, grants and error codes as before;
-- each now also writes its audit entry after the change succeeded.
-- ---------------------------------------------------------------------------------------

create or replace function public.approve_submission(submission_id uuid, selling_price numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  sub public.purchase_submissions;
  new_status public.batch_status;
  new_batch_id uuid;
begin
  -- Authorisation first, so a non-Admin learns nothing about which ids exist.
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can approve a submission' using errcode = '42501';
  end if;

  if submission_id is null then
    raise exception 'submission_id is required' using errcode = '22023';
  end if;

  -- Whole pesewas from 0 to Number.MAX_SAFE_INTEGER. NaN sorts above every number,
  -- but is checked explicitly for clarity. A price below the cost is allowed.
  if selling_price is null
    or selling_price = 'NaN'::numeric
    or selling_price < 0
    or selling_price <> trunc(selling_price)
    or selling_price > 9007199254740991
  then
    raise exception 'selling_price must be a whole number from 0 to 9007199254740991'
      using errcode = '22023';
  end if;

  -- Lock the submission before reading its status, so two callers cannot both see pending.
  select * into sub
  from public.purchase_submissions s
  where s.id = submission_id
  for update;

  if not found then
    raise exception 'submission % not found', submission_id using errcode = 'P0002';
  end if;

  if sub.status <> 'pending' then
    raise exception 'submission is already %', sub.status using errcode = '55000';
  end if;

  -- Per-item lock, so two approvals for one item are serialised: one gets active,
  -- the other queued, instead of one failing on the one-active-per-item index.
  -- Assumption: an inactive item can still be approved; the stock was already bought.
  perform 1 from public.items i where i.id = sub.item_id for update;

  -- A queued batch with no active one (the active batch just emptied and promotion
  -- has not run yet) still counts, so a new batch cannot jump the queue.
  if exists (
    select 1 from public.inventory_batches b
    where b.item_id = sub.item_id and b.status in ('active', 'queued')
  ) then
    new_status := 'queued';
  else
    new_status := 'active';
  end if;

  -- clock_timestamp() is taken after the item lock, so approved_at order
  -- matches approval order even when transactions overlap.
  insert into public.inventory_batches (
    item_id, source_submission_id, cost_price, selling_price,
    quantity_purchased, quantity_remaining, status, approved_at
  ) values (
    sub.item_id, sub.id, sub.unit_cost, selling_price,
    sub.quantity, sub.quantity, new_status, clock_timestamp()
  )
  returning id into new_batch_id;

  update public.purchase_submissions s set status = 'approved' where s.id = sub.id;

  -- The selling price is only ever set here, so this is the "price set" entry (#45).
  perform public.audit_write(
    auth.uid(), 'submission_approved', 'submission', sub.id,
    jsonb_build_object('status', 'pending'),
    jsonb_build_object(
      'status', 'approved', 'batch_id', new_batch_id, 'item_id', sub.item_id,
      'selling_price', selling_price, 'cost_price', sub.unit_cost,
      'quantity', sub.quantity, 'batch_status', new_status));

  return new_batch_id;
end;
$$;

create or replace function public.reject_submission(submission_id uuid, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_status public.submission_status;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can reject a submission' using errcode = '42501';
  end if;

  if submission_id is null then
    raise exception 'submission_id is required' using errcode = '22023';
  end if;

  -- The reason is stored exactly as given, not trimmed.
  if reason is null or reason ~ '^\s*$' then
    raise exception 'reason is required' using errcode = '22023';
  end if;

  select s.status into current_status
  from public.purchase_submissions s
  where s.id = submission_id
  for update;

  if not found then
    raise exception 'submission % not found', submission_id using errcode = 'P0002';
  end if;

  if current_status <> 'pending' then
    raise exception 'submission is already %', current_status using errcode = '55000';
  end if;

  update public.purchase_submissions s
  set status = 'rejected', rejection_reason = reason
  where s.id = submission_id;

  perform public.audit_write(
    auth.uid(), 'submission_rejected', 'submission', submission_id,
    jsonb_build_object('status', 'pending'),
    jsonb_build_object('status', 'rejected', 'rejection_reason', reason));
end;
$$;

create or replace function public.resolve_flag(flag_id uuid, note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_status public.flag_status;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can resolve a flag' using errcode = '42501';
  end if;

  if flag_id is null then
    raise exception 'flag_id is required' using errcode = '22023';
  end if;

  -- The note is stored exactly as given, not trimmed.
  if note is null or note ~ '^\s*$' then
    raise exception 'note is required' using errcode = '22023';
  end if;

  select f.status into current_status
  from public.flags f
  where f.id = flag_id
  for update;

  if not found then
    raise exception 'flag % not found', flag_id using errcode = 'P0002';
  end if;

  if current_status <> 'open' then
    raise exception 'flag is already %', current_status using errcode = '55000';
  end if;

  update public.flags f
  set status = 'resolved',
      resolved_by = auth.uid(),
      resolved_at = now(),
      resolution_note = note
  where f.id = flag_id;

  perform public.audit_write(
    auth.uid(), 'flag_resolved', 'flag', flag_id,
    jsonb_build_object('status', 'open'),
    jsonb_build_object('status', 'resolved', 'resolution_note', note));
end;
$$;

create or replace function public.adjust_stock(
  batch_id uuid,
  quantity_change numeric,
  category public.stock_adjustment_category,
  reason text,
  adjustment_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_item uuid;
  v_approved timestamptz;
  v_remaining numeric;
  v_purchased numeric;
  v_status public.batch_status;
  v_new_status public.batch_status;
  v_result numeric;
  v_existing public.stock_adjustments;
  v_id uuid;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can adjust stock' using errcode = '42501';
  end if;

  if batch_id is null then
    raise exception 'batch_id is required' using errcode = '22023';
  end if;

  -- NaN and Infinity are caught by the bound checks (NaN sorts above every number).
  if quantity_change is null
    or quantity_change = 0
    or quantity_change <> trunc(quantity_change)
    or quantity_change > 9007199254740991
    or quantity_change < -9007199254740991
  then
    raise exception 'quantity_change must be a whole number other than 0, from -9007199254740991 to 9007199254740991'
      using errcode = '22023';
  end if;

  if category is null then
    raise exception 'category is required' using errcode = '22023';
  end if;

  if reason is null or reason ~ '^\s*$' then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  -- Not btrim: it removes spaces only, \s also covers tab and newline.
  v_reason := regexp_replace(reason, '^\s+|\s+$', '', 'g');
  if char_length(v_reason) > 500 then
    raise exception 'reason must be 500 characters or fewer' using errcode = '22023';
  end if;

  if category = 'found' and quantity_change < 0 then
    raise exception 'a found adjustment must increase stock' using errcode = '22023';
  end if;
  if category in ('damaged', 'missing') and quantity_change > 0 then
    raise exception 'a damaged or missing adjustment must decrease stock'
      using errcode = '22023';
  end if;

  select ib.item_id into v_item
  from public.inventory_batches ib
  where ib.id = batch_id;
  if not found then
    raise exception 'batch % not found', batch_id using errcode = 'P0002';
  end if;

  perform 1 from public.items i where i.id = v_item for no key update;

  perform 1
  from public.inventory_batches ib
  where ib.item_id = v_item
  order by ib.approved_at asc nulls last, ib.id
  for update;

  select ib.approved_at, ib.quantity_remaining, ib.quantity_purchased, ib.status
  into v_approved, v_remaining, v_purchased, v_status
  from public.inventory_batches ib
  where ib.id = batch_id;
  if not found then
    raise exception 'batch % not found', batch_id using errcode = 'P0002';
  end if;

  if v_approved is null then
    raise exception 'batch is not approved yet' using errcode = '55000';
  end if;

  -- Replay of the same attempt: the existing id comes back and nothing is written, so no
  -- second audit entry either.
  if adjustment_id is not null then
    select * into v_existing
    from public.stock_adjustments sa
    where sa.id = adjustment_id;
    if found then
      if v_existing.batch_id = batch_id
        and v_existing.quantity_change = quantity_change
        and v_existing.category = adjust_stock.category
        and v_existing.reason = v_reason
        and v_existing.adjusted_by = auth.uid()
      then
        return v_existing.id;
      end if;
      raise exception 'adjustment id already used for a different adjustment'
        using errcode = '23505';
    end if;
  end if;

  v_result := v_remaining + quantity_change;
  if v_result < 0 then
    raise exception 'adjustment would take the batch below 0' using errcode = '23514';
  end if;
  if v_result > v_purchased then
    raise exception 'adjustment would take the batch above the quantity purchased'
      using errcode = '23514';
  end if;

  update public.inventory_batches ib
  set quantity_remaining = v_result,
      status = case
        when v_result = 0 then 'depleted'::public.batch_status
        when ib.status = 'depleted' then 'queued'::public.batch_status
        else ib.status end
  where ib.id = batch_id;

  perform public.inventory_batches_set_active(v_item);

  -- clock_timestamp(), read after the locks: now() would be the start of the transaction,
  -- so an adjustment applied later by a session whose transaction began earlier would carry
  -- an earlier time (the history is ordered by created_at, #39).
  insert into public.stock_adjustments
    (id, batch_id, quantity_change, category, reason, adjusted_by, created_at)
  values (
    coalesce(adjustment_id, gen_random_uuid()), batch_id, quantity_change,
    adjust_stock.category, v_reason, auth.uid(), clock_timestamp())
  returning id into v_id;

  -- The status after the promotion above (the batch may have become active).
  select ib.status into v_new_status from public.inventory_batches ib where ib.id = batch_id;
  perform public.audit_write(
    auth.uid(), 'stock_adjusted', 'batch', batch_id,
    jsonb_build_object('quantity_remaining', v_remaining, 'status', v_status),
    jsonb_build_object(
      'quantity_remaining', v_result, 'status', v_new_status, 'adjustment_id', v_id,
      'quantity_change', quantity_change, 'category', adjust_stock.category,
      'reason', v_reason));

  return v_id;
end;
$$;

create or replace function public.admin_assign_new_user(p_actor uuid, p_target uuid, p_role public.app_role)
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

  if v_before is distinct from v_after then
    perform public.audit_write(p_actor, 'user_created', 'user', p_target, null, v_after);
  end if;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

create or replace function public.admin_set_user_role(p_actor uuid, p_target uuid, p_role public.app_role)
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

  if v_before is distinct from v_after then
    perform public.audit_write(p_actor, 'user_role_changed', 'user', p_target, v_before, v_after);
  end if;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

create or replace function public.admin_set_user_active(p_actor uuid, p_target uuid, p_active boolean)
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

  if v_before is distinct from v_after then
    perform public.audit_write(
      p_actor,
      case when p_active then 'user_reactivated' else 'user_deactivated' end,
      'user', p_target, v_before, v_after);
  end if;
  return jsonb_build_object('before', v_before, 'after', v_after);
end;
$$;

-- Re-assert the grants (create or replace keeps them; stated again so they are visible here).
revoke all on function public.approve_submission(uuid, numeric) from public, anon;
revoke all on function public.reject_submission(uuid, text) from public, anon;
revoke all on function public.resolve_flag(uuid, text) from public, anon;
revoke all on function public.adjust_stock(uuid, numeric, public.stock_adjustment_category, text, uuid)
  from public, anon;
grant execute on function public.approve_submission(uuid, numeric) to authenticated;
grant execute on function public.reject_submission(uuid, text) to authenticated;
grant execute on function public.resolve_flag(uuid, text) to authenticated;
grant execute on function public.adjust_stock(uuid, numeric, public.stock_adjustment_category, text, uuid)
  to authenticated;
revoke all on function public.admin_assign_new_user(uuid, uuid, public.app_role) from public, anon, authenticated;
revoke all on function public.admin_set_user_role(uuid, uuid, public.app_role) from public, anon, authenticated;
revoke all on function public.admin_set_user_active(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.admin_assign_new_user(uuid, uuid, public.app_role) to service_role;
grant execute on function public.admin_set_user_role(uuid, uuid, public.app_role) to service_role;
grant execute on function public.admin_set_user_active(uuid, uuid, boolean) to service_role;
