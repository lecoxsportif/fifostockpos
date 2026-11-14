-- Inventory batches (issue #9).
-- Stock is tracked as FIFO batches, each with its own cost and selling price.
-- Column names match the DB: comments in packages/shared/src/inventory-batch.ts.
-- Access policies come with #16; until then nobody but the service key can touch it.

create type public.batch_status as enum ('queued', 'active', 'depleted');

create table public.inventory_batches (
  -- Batches are created server side, not by phones, so the database generates the id.
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items (id) on delete restrict,
  -- Null for future manual batches (#39).
  source_submission_id uuid references public.purchase_submissions (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and the whole-number checks below reject it instead.
  -- Prices are whole pesewas; the table does not enforce a margin.
  cost_price numeric not null,
  selling_price numeric not null,
  quantity_purchased numeric not null,
  quantity_remaining numeric not null,
  status public.batch_status not null,
  -- Null while queued and not yet approved.
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  constraint inventory_batches_cost_price_nonnegative check (cost_price >= 0),
  constraint inventory_batches_cost_price_whole check (cost_price = trunc(cost_price)),
  constraint inventory_batches_cost_price_max check (cost_price <= 9007199254740991),
  constraint inventory_batches_selling_price_nonnegative check (selling_price >= 0),
  constraint inventory_batches_selling_price_whole check (selling_price = trunc(selling_price)),
  constraint inventory_batches_selling_price_max check (selling_price <= 9007199254740991),
  constraint inventory_batches_quantity_purchased_min check (quantity_purchased >= 1),
  constraint inventory_batches_quantity_purchased_whole
    check (quantity_purchased = trunc(quantity_purchased)),
  constraint inventory_batches_quantity_purchased_max
    check (quantity_purchased <= 9007199254740991),
  constraint inventory_batches_quantity_remaining_nonnegative check (quantity_remaining >= 0),
  constraint inventory_batches_quantity_remaining_whole
    check (quantity_remaining = trunc(quantity_remaining)),
  constraint inventory_batches_quantity_remaining_max
    check (quantity_remaining <= 9007199254740991),
  constraint inventory_batches_remaining_within_purchased
    check (quantity_remaining <= quantity_purchased),
  -- Depleted means exactly zero left; queued and active need stock.
  constraint inventory_batches_status_remaining
    check ((status = 'depleted') = (quantity_remaining = 0)),
  -- Only a queued batch may still be waiting for approval.
  constraint inventory_batches_approved_at_required
    check (status = 'queued' or approved_at is not null),
  -- One batch per submission; any number of null (manual) batches are allowed.
  constraint inventory_batches_source_submission_id_key unique (source_submission_id)
);

-- At most one active batch per item.
create unique index inventory_batches_one_active_per_item_idx
  on public.inventory_batches (item_id) where status = 'active';

-- FIFO order: order by approved_at asc nulls last, id asc.
create index inventory_batches_fifo_idx
  on public.inventory_batches (item_id, approved_at, id);

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.inventory_batches enable row level security;

revoke all on table public.inventory_batches from public, anon, authenticated;
