-- Merge a duplicate item into the item that stays (issue #58).
-- admin_merge_items(survivor, duplicate) moves every FIFO batch and purchase submission of the
-- duplicate to the survivor in one transaction, retires the duplicate (kept, inactive, pointing
-- at the survivor) and writes the audit entry. Sales history (sale_lines, allocations, refunds)
-- is append-only (#11) and stays on the duplicate, so the duplicate row is never deleted.

-- ---------------------------------------------------------------------------------------
-- items.merged_into. Not in any column grant: no client can write it, only the function below
-- (a security definer owned by the table owner) can. A retired item is always inactive, so an
-- Admin cannot reactivate it by an ordinary edit.
-- ---------------------------------------------------------------------------------------
alter table public.items
  add column merged_into uuid references public.items (id) on delete restrict;
alter table public.items
  add constraint items_merged_into_not_self check (merged_into is null or merged_into <> id);
alter table public.items
  add constraint items_merged_into_inactive check (merged_into is null or not active);
create index items_merged_into_idx on public.items (merged_into);

-- ---------------------------------------------------------------------------------------
-- New audit action.
-- ---------------------------------------------------------------------------------------
alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'submission_approved', 'submission_rejected', 'stock_adjusted', 'flag_resolved',
  'user_created', 'user_role_changed', 'user_deactivated', 'user_reactivated',
  'items_merged'));

-- ---------------------------------------------------------------------------------------
-- Late submissions (D5): a submission inserted for a retired item is stored for the survivor.
-- The item row is locked FOR SHARE first: a merge in progress holds it FOR UPDATE, so the
-- insert waits and then reads the committed merged_into (fresh snapshot per statement).
-- ---------------------------------------------------------------------------------------
create function public.purchase_submissions_redirect_merged()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_into uuid;
begin
  select i.merged_into into v_into
  from public.items i
  where i.id = new.item_id
  for share;
  if v_into is not null then
    new.item_id := v_into;
  end if;
  return new;
end;
$$;

create trigger purchase_submissions_redirect_merged
  before insert on public.purchase_submissions
  for each row execute function public.purchase_submissions_redirect_merged();
alter table public.purchase_submissions
  enable always trigger purchase_submissions_redirect_merged;

revoke all on function public.purchase_submissions_redirect_merged()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------
-- approve_submission (#10, audit #45), replaced with create or replace: same signature,
-- behaviour, grants and errors. Only the lock order changes: the ITEM is locked before the
-- submission (the order of admin_merge_items, which locks items first and then updates the
-- submissions), so an approval and a merge of the same item cannot deadlock. The item is
-- found by an unlocked read; if a merge moved the submission meanwhile, the loop follows it.
-- ---------------------------------------------------------------------------------------
create or replace function public.approve_submission(submission_id uuid, selling_price numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  sub public.purchase_submissions;
  v_item uuid;
  v_seen uuid;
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

  -- Per-item lock first (see the header): it serialises two approvals for one item (one gets
  -- active, the other queued) and keeps a merge of the item out while we work.
  -- Assumption: an inactive item can still be approved; the stock was already bought.
  loop
    select s.item_id into v_item
    from public.purchase_submissions s
    where s.id = submission_id;
    if not found then
      raise exception 'submission % not found', submission_id using errcode = 'P0002';
    end if;

    perform 1 from public.items i where i.id = v_item for update;

    -- With the item locked it cannot be merged away; re-read to see whether it moved while
    -- we waited for the lock.
    select s.item_id into v_seen
    from public.purchase_submissions s
    where s.id = submission_id;
    exit when v_seen is not distinct from v_item;
  end loop;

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

-- ---------------------------------------------------------------------------------------
-- admin_merge_items. Lock order (item_price_state.sql): both item rows in id order, then the
-- batches of both items in FIFO order, then the price state of both items last.
-- Errors: 42501 not an active Admin; 22023 bad arguments; P0002 unknown item; 55000 the pair
-- cannot be merged (duplicate already merged, survivor inactive or already merged).
-- ---------------------------------------------------------------------------------------
create function public.admin_merge_items(p_survivor uuid, p_duplicate uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.items;
  v_d public.items;
  v_batches uuid[];
  v_subs uuid[];
  v_before jsonb;
  v_after jsonb;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can merge items' using errcode = '42501';
  end if;

  if p_survivor is null or p_duplicate is null then
    raise exception 'both items are required' using errcode = '22023';
  end if;
  if p_survivor = p_duplicate then
    raise exception 'an item cannot be merged into itself' using errcode = '22023';
  end if;

  perform 1 from public.items i
  where i.id in (p_survivor, p_duplicate)
  order by i.id
  for update;

  select * into v_s from public.items i where i.id = p_survivor;
  if not found then
    raise exception 'item % not found', p_survivor using errcode = 'P0002';
  end if;
  select * into v_d from public.items i where i.id = p_duplicate;
  if not found then
    raise exception 'item % not found', p_duplicate using errcode = 'P0002';
  end if;

  if v_d.merged_into is not null then
    raise exception 'item % is already merged into another item', p_duplicate
      using errcode = '55000';
  end if;
  if v_s.merged_into is not null then
    raise exception 'item % is already merged into another item', p_survivor
      using errcode = '55000';
  end if;
  if not v_s.active then
    raise exception 'item % is inactive and cannot be the item that stays', p_survivor
      using errcode = '55000';
  end if;

  -- The batches of both items, in FIFO order (the lock order of #12 and #14).
  perform 1 from public.inventory_batches b
  where b.item_id in (p_survivor, p_duplicate)
  order by b.approved_at asc nulls last, b.id
  for update;

  select coalesce(array_agg(b.id order by b.id), '{}') into v_batches
  from public.inventory_batches b where b.item_id = p_duplicate;
  select coalesce(array_agg(s.id order by s.id), '{}') into v_subs
  from public.purchase_submissions s where s.item_id = p_duplicate;

  v_before := jsonb_build_object(
    'survivor', jsonb_build_object(
      'id', v_s.id, 'name', v_s.name, 'barcode', v_s.barcode, 'unit', v_s.unit,
      'reorder_threshold', v_s.reorder_threshold, 'target_stock', v_s.target_stock,
      'active', v_s.active, 'merged_into', v_s.merged_into),
    'duplicate', jsonb_build_object(
      'id', v_d.id, 'name', v_d.name, 'barcode', v_d.barcode, 'unit', v_d.unit,
      'reorder_threshold', v_d.reorder_threshold, 'target_stock', v_d.target_stock,
      'active', v_d.active, 'merged_into', v_d.merged_into),
    'batch_ids', to_jsonb(v_batches),
    'submission_ids', to_jsonb(v_subs));

  -- Only one batch per item may be active: demote the duplicate's, move everything, then let
  -- the shared rule of #14 choose the one active batch of the survivor.
  update public.inventory_batches b set status = 'queued'
  where b.item_id = p_duplicate and b.status = 'active';
  update public.inventory_batches b set item_id = p_survivor where b.item_id = p_duplicate;
  perform public.inventory_batches_set_active(p_survivor);

  update public.purchase_submissions s set item_id = p_survivor where s.item_id = p_duplicate;

  update public.items i set active = false, merged_into = p_survivor where i.id = p_duplicate;
  -- Items that were merged into the duplicate earlier now point at the survivor: no chains.
  update public.items i set merged_into = p_survivor where i.merged_into = p_duplicate;

  -- Price state last (the lock order). The triggers have refreshed it already; this makes the
  -- final state explicit for both items.
  perform public.item_price_state_refresh(least(p_survivor, p_duplicate));
  perform public.item_price_state_refresh(greatest(p_survivor, p_duplicate));

  select * into v_s from public.items i where i.id = p_survivor;
  select * into v_d from public.items i where i.id = p_duplicate;
  v_after := jsonb_build_object(
    'survivor', jsonb_build_object(
      'id', v_s.id, 'name', v_s.name, 'barcode', v_s.barcode, 'unit', v_s.unit,
      'reorder_threshold', v_s.reorder_threshold, 'target_stock', v_s.target_stock,
      'active', v_s.active, 'merged_into', v_s.merged_into),
    'duplicate', jsonb_build_object(
      'id', v_d.id, 'name', v_d.name, 'barcode', v_d.barcode, 'unit', v_d.unit,
      'reorder_threshold', v_d.reorder_threshold, 'target_stock', v_d.target_stock,
      'active', v_d.active, 'merged_into', v_d.merged_into),
    'batches_moved', cardinality(v_batches),
    'submissions_moved', cardinality(v_subs),
    'batch_ids', to_jsonb(v_batches),
    'submission_ids', to_jsonb(v_subs));

  -- Same transaction: if this fails the whole merge fails.
  perform public.audit_write(
    auth.uid(), 'items_merged', 'item', p_survivor, v_before, v_after);

  return jsonb_build_object(
    'survivor_id', p_survivor, 'duplicate_id', p_duplicate,
    'batches_moved', cardinality(v_batches), 'submissions_moved', cardinality(v_subs));
end;
$$;

revoke all on function public.admin_merge_items(uuid, uuid) from public, anon;
grant execute on function public.admin_merge_items(uuid, uuid) to authenticated;
