-- FIFO allocation of sales to inventory batches (issue #12).
-- Every sale line is deducted, in the same transaction, from the item's oldest batches
-- that still have stock. Each allocation records that batch's own cost and selling price.
-- Units that no batch can cover are recorded as a shortfall (read by #13 and #18).
-- Column names match the DB: comments in packages/shared (aligned by #55).
-- Access policies come with #16 (they decide who can read these tables); until then
-- nobody but the service key can touch them.

create table public.sale_line_allocations (
  id uuid primary key default gen_random_uuid(),
  sale_line_id uuid not null references public.sale_lines (id) on delete restrict,
  batch_id uuid not null references public.inventory_batches (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and the whole-number checks below reject it instead.
  -- A zero-quantity allocation is never created.
  quantity numeric not null,
  -- The batch's cost_price and selling_price at allocation time, in whole pesewas.
  unit_cost numeric not null,
  unit_price_expected numeric not null,
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  -- NaN sorts above every number in Postgres, so the upper bounds reject it too.
  constraint sale_line_allocations_quantity_min check (quantity >= 1),
  constraint sale_line_allocations_quantity_whole check (quantity = trunc(quantity)),
  constraint sale_line_allocations_quantity_max check (quantity <= 9007199254740991),
  constraint sale_line_allocations_unit_cost_nonnegative check (unit_cost >= 0),
  constraint sale_line_allocations_unit_cost_whole check (unit_cost = trunc(unit_cost)),
  constraint sale_line_allocations_unit_cost_max check (unit_cost <= 9007199254740991),
  constraint sale_line_allocations_unit_price_expected_nonnegative
    check (unit_price_expected >= 0),
  constraint sale_line_allocations_unit_price_expected_whole
    check (unit_price_expected = trunc(unit_price_expected)),
  constraint sale_line_allocations_unit_price_expected_max
    check (unit_price_expected <= 9007199254740991),
  -- A line takes from a batch at most once.
  constraint sale_line_allocations_line_batch_key unique (sale_line_id, batch_id)
);

create index sale_line_allocations_sale_line_id_idx
  on public.sale_line_allocations (sale_line_id);
create index sale_line_allocations_batch_id_idx
  on public.sale_line_allocations (batch_id);

-- Units a line asked for that no batch could cover. A row exists only when units are
-- missing. It cannot be a column on sale_lines: that table is append-only (#11).
-- #13 raises the oversell flag from a row here (reference_id = sale_line_id).
create table public.sale_line_shortfalls (
  sale_line_id uuid primary key references public.sale_lines (id) on delete restrict,
  quantity numeric not null,
  created_at timestamptz not null default now(),
  constraint sale_line_shortfalls_quantity_min check (quantity >= 1),
  constraint sale_line_shortfalls_quantity_whole check (quantity = trunc(quantity)),
  constraint sale_line_shortfalls_quantity_max check (quantity <= 9007199254740991)
);

-- Allocation runs AFTER INSERT, not before: allocations reference the line by foreign
-- key, so the line must exist. An after-row trigger does not fire for a row skipped by
-- `on conflict (id) do nothing`, so a re-sent line allocates nothing. The trigger never
-- updates sale_lines. A line is allocated once, at its insert, and never recomputed.
--
-- security definer: it must update inventory_batches and insert into the two tables
-- above while all privileges on them are revoked from public, anon and authenticated.
-- It is the only path that changes a batch's remaining quantity after approval.
-- It does not look at auth.uid(): every caller is allocated the same way.
-- An inactive item can still be sold and allocated (same rule as #10 and #11).
--
-- Locking order, to avoid deadlocks: first the item row, then the item's batches in
-- FIFO order. The item lock is `for no key update`, not `for update`: the foreign key
-- check on the new line already holds a key-share lock on the item row, so two sales
-- of one item that each took `for update` would deadlock (40P01). `for no key update`
-- still conflicts with the `for update` that approve_submission takes on the same row,
-- so a sale and an approval for one item are serialised.
create function public.sale_lines_allocate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  needed numeric := new.quantity;
  b record;
  taken numeric;
begin
  perform 1 from public.items i where i.id = new.item_id for no key update;

  -- FIFO: approved_at ascending, then id. A batch with a null approved_at (queued, not
  -- yet approved) is never drawn from.
  for b in
    select ib.id, ib.cost_price, ib.selling_price, ib.quantity_remaining
    from public.inventory_batches ib
    where ib.item_id = new.item_id
      and ib.approved_at is not null
      and ib.quantity_remaining > 0
    order by ib.approved_at, ib.id
    for update
  loop
    exit when needed = 0;
    taken := least(needed, b.quantity_remaining);

    insert into public.sale_line_allocations (
      sale_line_id, batch_id, quantity, unit_cost, unit_price_expected
    ) values (
      new.id, b.id, taken, b.cost_price, b.selling_price
    );

    -- Remaining and status change in one update: the table check requires both.
    if taken = b.quantity_remaining then
      update public.inventory_batches ib
      set quantity_remaining = 0, status = 'depleted'
      where ib.id = b.id;
    else
      update public.inventory_batches ib
      set quantity_remaining = ib.quantity_remaining - taken
      where ib.id = b.id;
    end if;

    needed := needed - taken;
  end loop;

  if needed > 0 then
    insert into public.sale_line_shortfalls (sale_line_id, quantity)
    values (new.id, needed);
  end if;

  -- Depleted batches are updated above, so the one-active-per-item index is free now:
  -- activate the oldest approved batch with stock if the item has no active batch.
  if not exists (
    select 1 from public.inventory_batches ib
    where ib.item_id = new.item_id and ib.status = 'active'
  ) then
    update public.inventory_batches ib
    set status = 'active'
    where ib.id = (
      select nb.id from public.inventory_batches nb
      where nb.item_id = new.item_id
        and nb.approved_at is not null
        and nb.quantity_remaining > 0
      order by nb.approved_at, nb.id
      limit 1
    );
  end if;

  return null;
end;
$$;

create trigger sale_lines_allocate
  after insert on public.sale_lines
  for each row execute function public.sale_lines_allocate();

-- Append-only, like sales and sale_lines (#11): reuse prevent_sales_change, which
-- reports '<table> is append-only' with 23000.
create trigger sale_line_allocations_append_only
  before update or delete on public.sale_line_allocations
  for each row execute function public.prevent_sales_change();
create trigger sale_line_allocations_no_truncate
  before truncate on public.sale_line_allocations
  for each statement execute function public.prevent_sales_change();
create trigger sale_line_shortfalls_append_only
  before update or delete on public.sale_line_shortfalls
  for each row execute function public.prevent_sales_change();
create trigger sale_line_shortfalls_no_truncate
  before truncate on public.sale_line_shortfalls
  for each statement execute function public.prevent_sales_change();

-- `enable always` so the triggers also fire under session_replication_role = replica;
-- the allocation trigger too, so stock cannot be left un-deducted silently.
alter table public.sale_lines enable always trigger sale_lines_allocate;
alter table public.sale_line_allocations enable always trigger sale_line_allocations_append_only;
alter table public.sale_line_allocations enable always trigger sale_line_allocations_no_truncate;
alter table public.sale_line_shortfalls enable always trigger sale_line_shortfalls_append_only;
alter table public.sale_line_shortfalls enable always trigger sale_line_shortfalls_no_truncate;

revoke all on function public.sale_lines_allocate() from public, anon, authenticated;

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.sale_line_allocations enable row level security;
alter table public.sale_line_shortfalls enable row level security;

revoke all on table public.sale_line_allocations from public, anon, authenticated;
revoke all on table public.sale_line_shortfalls from public, anon, authenticated;
