-- Approve or reject a purchase submission (issue #10).
-- The Admin turns a pending submission into a FIFO batch, or rejects it, once only.
-- The batch table cannot check that its source submission is approved or that the
-- item matches; these functions guarantee both.

create function public.approve_submission(submission_id uuid, selling_price numeric)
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

  return new_batch_id;
end;
$$;

create function public.reject_submission(submission_id uuid, reason text)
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
end;
$$;

revoke all on function public.approve_submission(uuid, numeric) from public, anon;
revoke all on function public.reject_submission(uuid, text) from public, anon;
grant execute on function public.approve_submission(uuid, numeric) to authenticated;
grant execute on function public.reject_submission(uuid, text) to authenticated;
