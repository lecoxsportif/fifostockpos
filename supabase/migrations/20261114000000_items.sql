-- Item catalogue (issue #7).
-- Sellable items that both sourcing modes (barcode and dropdown) look up.
-- Column names match the Item schema in packages/shared/src/item.ts.
-- Access policies come with #16; until then nobody but the service key can touch it.

create extension if not exists pg_trgm with schema extensions;

create table public.items (
  id uuid primary key,
  name text not null,
  barcode text,
  unit text not null,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and whole-number checks below reject it instead.
  reorder_threshold numeric not null default 0,
  target_stock numeric not null default 0,
  active boolean not null default true,
  -- Null for service-key and seed inserts. Join to profiles.role to tell who created an item.
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint items_name_not_blank check (name !~ '^\s*$'),
  constraint items_unit_not_blank check (unit !~ '^\s*$'),
  constraint items_barcode_not_blank check (barcode is null or barcode !~ '^\s*$'),
  constraint items_reorder_threshold_nonnegative check (reorder_threshold >= 0),
  constraint items_reorder_threshold_whole check (reorder_threshold = trunc(reorder_threshold)),
  constraint items_target_stock_whole check (target_stock = trunc(target_stock)),
  -- Same upper bound as QuantitySchema (Number.MAX_SAFE_INTEGER).
  constraint items_reorder_threshold_max check (reorder_threshold <= 9007199254740991),
  constraint items_target_stock_max check (target_stock <= 9007199254740991),
  constraint items_target_stock_nonnegative check (target_stock >= 0),
  constraint items_target_stock_at_least_threshold check (target_stock >= reorder_threshold),
  -- Covers inactive items too, so a deactivated item's barcode cannot be reused.
  -- Nulls are distinct, so any number of items may have no barcode.
  -- The unique index also serves barcode lookups.
  constraint items_barcode_key unique (barcode)
);

-- Case-insensitive partial name search: where name ilike '%tomato%'
create index items_name_trgm_idx on public.items
  using gin (name extensions.gin_trgm_ops);

create index items_created_by_idx on public.items (created_by);

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.items enable row level security;

revoke all on table public.items from public, anon, authenticated;
