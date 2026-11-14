-- Refunds and voids (issue #14).
-- A mistaken sale is corrected by adding a reversing refund row, never by editing the
-- original. A refund takes effect when it is inserted: in the same transaction the
-- returned stock goes back to the batch(es) it came from, one `refund` flag is raised for
-- Admin review, and the sale, its lines and its allocations stay exactly as they were.
-- A void is not a separate thing: it is a refund of the whole remaining quantity of a line.
-- There is no amount column: the value of a refund is quantity x the line's
-- charged_unit_price (computed by #15 and #18).
-- The client supplies the ids, so a phone can re-send a refund safely: clients must insert
-- with `on conflict (id) do nothing`.
-- Column names match the DB (refund_method, not payment_method); aligning the shared
-- schema is #115.
-- Access policies come with #16; until then nobody but the service key can touch the tables.
-- Shift rules are deferred (#112): ownership is sales.cashier_id, Admins may refund anything.

create table public.refunds (
  -- Supplied by the client, deliberately no default.
  id uuid primary key,
  sale_line_id uuid not null references public.sale_lines (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and the whole-number checks below reject it instead.
  quantity numeric not null,
  reason text not null,
  -- May differ from the sale's payment_method; not checked.
  refund_method public.payment_method not null,
  cashier_id uuid not null references public.profiles (id) on delete restrict,
  -- Not compared with the sale's device_time (phone clocks drift).
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  -- NaN sorts above every number in Postgres, so the upper bound rejects it too.
  constraint refunds_quantity_min check (quantity >= 1),
  constraint refunds_quantity_whole check (quantity = trunc(quantity)),
  constraint refunds_quantity_max check (quantity <= 9007199254740991),
  -- Blank = matches ^\s*$, same test as flags notes. The reason is stored as given.
  constraint refunds_reason_not_blank check (reason !~ '^\s*$')
);

create index refunds_sale_line_id_idx on public.refunds (sale_line_id);
create index refunds_cashier_id_idx on public.refunds (cashier_id);

-- Exactly what each refund took. sale_line_allocation_id is null for oversold units
-- (units sold that no batch ever covered): they return no stock.
-- For every refund the quantities here add up to refunds.quantity.
create table public.refund_allocations (
  id uuid primary key default gen_random_uuid(),
  refund_id uuid not null references public.refunds (id) on delete restrict,
  sale_line_allocation_id uuid references public.sale_line_allocations (id) on delete restrict,
  quantity numeric not null,
  created_at timestamptz not null default now(),
  constraint refund_allocations_quantity_min check (quantity >= 1),
  constraint refund_allocations_quantity_whole check (quantity = trunc(quantity)),
  constraint refund_allocations_quantity_max check (quantity <= 9007199254740991),
  constraint refund_allocations_refund_allocation_key
    unique (refund_id, sale_line_allocation_id)
);

-- A unique constraint treats nulls as distinct, so the oversold row needs its own index.
create unique index refund_allocations_one_oversold_per_refund
  on public.refund_allocations (refund_id) where sale_line_allocation_id is null;
create index refund_allocations_refund_id_idx on public.refund_allocations (refund_id);
create index refund_allocations_sale_line_allocation_id_idx
  on public.refund_allocations (sale_line_allocation_id);

-- One flag per refund. #13's index only covers price_variance and oversell.
create unique index flags_one_per_refund
  on public.flags (reference_id) where type = 'refund';

-- Caller identity and authorization. Runs BEFORE INSERT, so before the table constraints
-- and before the conflict check of `on conflict (id) do nothing`: a refund re-sent by
-- someone who may not refund the line is rejected with 42501, not silently ignored.
-- Signed-in caller: allowed if they are the cashier of the line's sale or an active Admin;
-- cashier_id and created_at are then set by the server, client values are ignored.
-- Service-key and seed inserts (no user) keep the supplied values and may refund any line.
-- A sale_line_id that does not exist is left for the foreign key (23503).
-- security definer: it reads sales while all privileges on it are revoked.
create function public.refunds_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale_cashier uuid;
begin
  if auth.uid() is not null then
    select s.cashier_id into sale_cashier
    from public.sale_lines sl
    join public.sales s on s.id = sl.sale_id
    where sl.id = new.sale_line_id;

    if found
      and sale_cashier is distinct from auth.uid()
      and public.current_app_role() is distinct from 'admin'
    then
      raise exception 'only the cashier of the sale or an admin can refund a line'
        using errcode = '42501';
    end if;

    new.cashier_id := auth.uid();
    new.created_at := now();
  end if;
  return new;
end;
$$;

create trigger refunds_before_insert
  before insert on public.refunds
  for each row execute function public.refunds_before_insert();

-- Stock return rule and flag. Runs AFTER INSERT, so a row skipped by
-- `on conflict (id) do nothing` runs nothing (no second flag, no stock change). It sorts
-- after the internal foreign key triggers (RI_ConstraintTrigger_*), so an unknown
-- sale_line_id or cashier_id fails 23503 before this runs.
-- It never updates sales, sale_lines, sale_line_allocations or sale_line_shortfalls.
-- security definer: it changes inventory_batches and inserts into refund_allocations and
-- flags while all privileges on them are revoked. It does not look at auth.uid().
--
-- Locking order, to avoid deadlocks (same as sale_lines_allocate, #12): first the item
-- row `for no key update` (it serialises with sales, other refunds and approve_submission
-- of that item; not `for update`, which deadlocks with the key-share lock the foreign key
-- check holds), then the item's approved batches in FIFO order `for update`. The bound and
-- the per-allocation capacity are computed only after the locks.
--
-- Which units come back: think of a line as its units in sale order, first the allocation
-- rows in FIFO order of their batch, then the oversold (shortfall) units. A refund takes
-- units from the END of that sequence: first the oversold units not yet refunded, then
-- allocation rows from the newest batch to the oldest, each giving back at most its own
-- quantity minus what earlier refunds already took from it. Earlier refunds are read from
-- refund_allocations (not refunds), so several rows of one multi-row insert are processed
-- in order without double counting.
--
-- Batch status rule: after every refund that returns stock, the item's active batch is
-- the oldest approved batch with remaining above 0 (approved_at, then id; a null
-- approved_at is never eligible); every other approved batch with stock is queued;
-- depleted stays depleted only at remaining 0. A depleted batch that gets stock becomes
-- queued in the same update as its remaining quantity (the table check requires both).
-- When the active batch changes, the old one is demoted before the new one is promoted
-- (one-active-per-item index).
create function public.refunds_return_stock()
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
  target uuid;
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
    select nb.id into target
    from public.inventory_batches nb
    where nb.item_id = line_item
      and nb.approved_at is not null
      and nb.quantity_remaining > 0
    order by nb.approved_at, nb.id
    limit 1;

    if not exists (
      select 1 from public.inventory_batches ib
      where ib.id = target and ib.status = 'active'
    ) then
      update public.inventory_batches ib
      set status = 'queued'
      where ib.item_id = line_item and ib.status = 'active';

      update public.inventory_batches ib
      set status = 'active'
      where ib.id = target;
    end if;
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

create trigger refunds_return_stock
  after insert on public.refunds
  for each row execute function public.refunds_return_stock();

-- Append-only, like sales (#11): reuse prevent_sales_change, which reports
-- '<table> is append-only' with 23000.
create trigger refunds_append_only
  before update or delete on public.refunds
  for each row execute function public.prevent_sales_change();
create trigger refunds_no_truncate
  before truncate on public.refunds
  for each statement execute function public.prevent_sales_change();
create trigger refund_allocations_append_only
  before update or delete on public.refund_allocations
  for each row execute function public.prevent_sales_change();
create trigger refund_allocations_no_truncate
  before truncate on public.refund_allocations
  for each statement execute function public.prevent_sales_change();

-- `enable always` so the triggers also fire under session_replication_role = replica;
-- the stock trigger too, so stock cannot be left un-returned silently.
alter table public.refunds enable always trigger refunds_before_insert;
alter table public.refunds enable always trigger refunds_return_stock;
alter table public.refunds enable always trigger refunds_append_only;
alter table public.refunds enable always trigger refunds_no_truncate;
alter table public.refund_allocations enable always trigger refund_allocations_append_only;
alter table public.refund_allocations enable always trigger refund_allocations_no_truncate;

revoke all on function public.refunds_before_insert() from public, anon, authenticated;
revoke all on function public.refunds_return_stock() from public, anon, authenticated;

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.refunds enable row level security;
alter table public.refund_allocations enable row level security;

revoke all on table public.refunds from public, anon, authenticated;
revoke all on table public.refund_allocations from public, anon, authenticated;
