-- Stock adjustments (issue #172).
-- A manual stock correction: an append-only table `stock_adjustments` and the Admin-only
-- function `adjust_stock`, which in one transaction changes one batch's quantity_remaining,
-- keeps the batch statuses right by the same rule as refunds (#14) and writes the adjustment
-- with who, when, why and what kind. Nobody can overwrite or delete an adjustment, and
-- nobody but this function changes a batch quantity (authenticated has no update on
-- inventory_batches). Undoing a mistake is a new adjustment of the opposite sign.
-- The table is not published to PowerSync (the mobile screens read it over REST, #39).

create type public.stock_adjustment_category as enum ('damaged', 'missing', 'found', 'other');

create table public.stock_adjustments (
  -- The function may supply it (idempotent retries), see adjust_stock.
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.inventory_batches (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal assigned to an
  -- integer column, and the whole-number checks below reject it instead.
  quantity_change numeric not null,
  category public.stock_adjustment_category not null,
  reason text not null,
  adjusted_by uuid not null references public.profiles (id) on delete restrict,
  -- The function sets it to clock_timestamp() after its locks; the default is for the owner.
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  -- NaN sorts above every number in Postgres, so abs(NaN) <= max is false and NaN is rejected.
  constraint stock_adjustments_quantity_change_nonzero check (quantity_change <> 0),
  constraint stock_adjustments_quantity_change_whole
    check (quantity_change = trunc(quantity_change)),
  constraint stock_adjustments_quantity_change_max
    check (abs(quantity_change) <= 9007199254740991),
  -- Category and sign agree; `other` goes both ways.
  constraint stock_adjustments_category_sign check (
    category = 'other'
    or (category = 'found' and quantity_change > 0)
    or (category in ('damaged', 'missing') and quantity_change < 0)
  ),
  -- Blank = matches ^\s*$, same test as the flags and refunds tables. Checked on the stored
  -- text: a direct insert is stored as given, only adjust_stock trims.
  constraint stock_adjustments_reason_not_blank check (reason !~ '^\s*$'),
  constraint stock_adjustments_reason_length check (char_length(reason) <= 500)
);

create index stock_adjustments_batch_id_created_at_id_idx
  on public.stock_adjustments (batch_id, created_at, id);
create index stock_adjustments_adjusted_by_idx on public.stock_adjustments (adjusted_by);

-- Append-only, like sales (#11): reuse prevent_sales_change, which reports
-- '<table> is append-only' with 23000. `enable always` so the triggers also fire under
-- session_replication_role = replica.
create trigger stock_adjustments_append_only
  before update or delete on public.stock_adjustments
  for each row execute function public.prevent_sales_change();
create trigger stock_adjustments_no_truncate
  before truncate on public.stock_adjustments
  for each statement execute function public.prevent_sales_change();
alter table public.stock_adjustments enable always trigger stock_adjustments_append_only;
alter table public.stock_adjustments enable always trigger stock_adjustments_no_truncate;

-- Access (#16 pattern): only an active Admin reads; nobody writes directly.
alter table public.stock_adjustments enable row level security;
revoke all on table public.stock_adjustments from public, anon, authenticated;
grant select on table public.stock_adjustments to authenticated;
create policy stock_adjustments_select_admin on public.stock_adjustments
  for select to authenticated
  using ((select public.current_app_role()) = 'admin');

-- The one definition of the batch status rule of #14 (see refunds_return_stock): the item's
-- active batch is the oldest approved batch with remaining above 0 (approved_at, then id; a
-- null approved_at is never eligible). When it is not that batch, the current active batch
-- (if any) is demoted FIRST and the target promoted second (one-active-per-item index).
-- It never changes a depleted batch, a batch with null approved_at or another item.
-- It locks NOTHING: the caller already holds the item lock (for no key update) and the
-- item's batch locks (for update). security definer, like item_price_state_refresh.
create function public.inventory_batches_set_active(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  select nb.id into target
  from public.inventory_batches nb
  where nb.item_id = p_item_id
    and nb.approved_at is not null
    and nb.quantity_remaining > 0
  order by nb.approved_at, nb.id
  limit 1;

  if target is null then
    return;
  end if;

  if exists (
    select 1 from public.inventory_batches ib
    where ib.id = target and ib.status = 'active'
  ) then
    return;
  end if;

  update public.inventory_batches ib
  set status = 'queued'
  where ib.item_id = p_item_id and ib.status = 'active';

  update public.inventory_batches ib
  set status = 'active'
  where ib.id = target;
end;
$$;

revoke all on function public.inventory_batches_set_active(uuid) from public, anon, authenticated;

-- refunds_return_stock (#14), replaced with create or replace: same signature, same
-- behaviour, same lock order. The only change is that the inline "demote then promote" block
-- (still only when stock > 0) is now the call to inventory_batches_set_active. The item and
-- batch locks stay inline here, before the call.
create or replace function public.refunds_return_stock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  line_item uuid;
  line_quantity numeric;
  already numeric;
  oversold_left numeric;
  needed numeric := new.quantity;
  stock numeric := 0;
  unreturned numeric := 0;
  take numeric;
  a record;
begin
  select sl.item_id, sl.quantity into line_item, line_quantity
  from public.sale_lines sl
  where sl.id = new.sale_line_id;

  perform 1 from public.items i where i.id = line_item for no key update;

  perform 1
  from public.inventory_batches ib
  where ib.item_id = line_item and ib.approved_at is not null
  order by ib.approved_at, ib.id
  for update;

  select coalesce(sum(ra.quantity), 0) into already
  from public.refund_allocations ra
  join public.refunds r on r.id = ra.refund_id
  where r.sale_line_id = new.sale_line_id;

  if already + new.quantity > line_quantity then
    raise exception 'refund exceeds the quantity still refundable' using errcode = '23514';
  end if;

  -- Oversold units first.
  select coalesce(
      (select s.quantity from public.sale_line_shortfalls s
       where s.sale_line_id = new.sale_line_id), 0)
    - coalesce(
      (select sum(ra.quantity)
       from public.refund_allocations ra
       join public.refunds r on r.id = ra.refund_id
       where r.sale_line_id = new.sale_line_id
         and ra.sale_line_allocation_id is null), 0)
  into oversold_left;

  take := least(needed, oversold_left);
  if take > 0 then
    insert into public.refund_allocations (refund_id, sale_line_allocation_id, quantity)
    values (new.id, null, take);
    unreturned := take;
    needed := needed - take;
  end if;

  -- Then allocation rows, newest batch first.
  for a in
    select sla.id, sla.batch_id,
      sla.quantity - coalesce(
        (select sum(ra.quantity) from public.refund_allocations ra
         where ra.sale_line_allocation_id = sla.id), 0) as capacity
    from public.sale_line_allocations sla
    join public.inventory_batches b on b.id = sla.batch_id
    where sla.sale_line_id = new.sale_line_id
    order by b.approved_at desc, b.id desc
  loop
    exit when needed = 0;
    continue when a.capacity <= 0;
    take := least(needed, a.capacity);

    insert into public.refund_allocations (refund_id, sale_line_allocation_id, quantity)
    values (new.id, a.id, take);

    update public.inventory_batches ib
    set quantity_remaining = ib.quantity_remaining + take,
        status = case when ib.status = 'depleted' then 'queued'::public.batch_status
                      else ib.status end
    where ib.id = a.batch_id;

    stock := stock + take;
    needed := needed - take;
  end loop;

  if needed > 0 then
    -- Cannot happen: the bound above guarantees capacity.
    raise exception 'refund could not be allocated' using errcode = 'XX000';
  end if;

  if stock > 0 then
    perform public.inventory_batches_set_active(line_item);
  end if;

  insert into public.flags (type, reference_type, reference_id, details)
  values (
    'refund', 'refund', new.id,
    jsonb_build_object(
      'sale_line_id', new.sale_line_id,
      'quantity', new.quantity,
      'refund_method', new.refund_method,
      'stock_returned', stock,
      'unreturned_quantity', unreturned
    )
  );

  return null;
end;
$$;

revoke all on function public.refunds_return_stock() from public, anon, authenticated;

-- Admin-only manual stock correction. Returns the id of the adjustment row. The parameter
-- names are the PostgREST call contract (POST /rest/v1/rpc/adjust_stock); because the
-- parameters batch_id, quantity_change, category and reason have the same names as columns,
-- every column reference below is table-qualified.
--
-- Checks, in this order, each raising before anything is written:
--   1 not an active Admin: 42501 (first, so a non-Admin learns nothing about which ids exist)
--   2 batch_id null: 22023
--   3 quantity_change null, NaN, 0, not whole or beyond +-9007199254740991: 22023
--   4 category null: 22023 (an unknown category text fails 22P02 before the body runs)
--   5 reason null or blank, or over 500 characters after trimming: 22023
--   6 sign and category disagree: 22023
--   7 unknown batch: P0002 (reads the item id only, no lock)
--   8 locks (below), then the batch is read again
--   9 batch not approved: 55000
--  10 replay check (adjustment_id)
--  11 result below 0 or above quantity_purchased: 23514
--
-- LOCK ORDER (same as sales #12, refunds #14 and approve_submission, so no cycle): the item
-- row FOR NO KEY UPDATE (not FOR UPDATE: the foreign key check holds a key-share lock),
-- then ALL the item's batches FOR UPDATE in FIFO order (approved_at ascending, nulls last,
-- then id), then the item_price_state row, which the existing triggers on inventory_batches
-- lock last when quantity_remaining changes (not locked explicitly; adjust_stock never calls
-- item_price_state_refresh). Everything after the locks is read in a new statement (fresh
-- snapshot in READ COMMITTED).
--
-- Retries: adjustment_id is the client's id for one attempt. If a row with that id exists
-- (looked up after the locks, so two simultaneous sends are serialised) and every value
-- equals the arguments and the caller, it is a replay: the existing id is returned and
-- nothing changes, even if the change would no longer fit. Otherwise 23505. Known limit: the
-- same id sent at the same moment for batches of two different items is not serialised by
-- the item lock; the second insert fails on the primary key with 23505 and Postgres' own
-- text, and changes nothing.
create function public.adjust_stock(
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

  return v_id;
end;
$$;

revoke all on function public.adjust_stock(uuid, numeric, public.stock_adjustment_category, text, uuid)
  from public, anon;
grant execute on function public.adjust_stock(uuid, numeric, public.stock_adjustment_category, text, uuid)
  to authenticated;
