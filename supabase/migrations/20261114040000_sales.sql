-- Sales and sale lines (issue #11).
-- Completed sales are append-only: nobody can edit, delete or truncate them.
-- The client supplies the ids, so a phone can re-send a sale or line safely:
-- clients must insert with `on conflict (id) do nothing`.
-- Column names match the DB: comments in packages/shared/src/sale.ts.
-- Access policies come with #16; until then nobody but the service key can touch them.
--
-- There is no total column: a sale's total is the sum of
-- quantity * charged_unit_price over its lines.

create type public.payment_method as enum ('cash', 'card', 'mobile_money');

create table public.sales (
  -- Supplied by the client, deliberately no default.
  id uuid primary key,
  cashier_id uuid not null references public.profiles (id) on delete restrict,
  -- Deliberately a plain uuid: no foreign key and no check against any table.
  -- Task #15 builds shifts after this one; the foreign key and the
  -- same-cashier / open-shift rule are added by #107, which must run after #15.
  shift_id uuid not null,
  device_time timestamptz not null,
  payment_method public.payment_method not null,
  -- Not required for any method.
  payment_reference text,
  created_at timestamptz not null default now(),
  constraint sales_payment_reference_not_blank
    check (payment_reference is null or payment_reference !~ '^\s*$')
);

create index sales_cashier_id_idx on public.sales (cashier_id);
create index sales_shift_id_idx on public.sales (shift_id);
create index sales_device_time_idx on public.sales (device_time);

create table public.sale_lines (
  -- Supplied by the client, deliberately no default.
  id uuid primary key,
  sale_id uuid not null references public.sales (id) on delete restrict,
  -- The table does not look at items.active: an inactive item can still be sold.
  item_id uuid not null references public.items (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and the whole-number checks below reject it instead.
  quantity numeric not null,
  -- Whole pesewas. Zero is allowed (a free item).
  charged_unit_price numeric not null,
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  -- NaN sorts above every number in Postgres, so the upper bounds reject it too.
  constraint sale_lines_quantity_min check (quantity >= 1),
  constraint sale_lines_quantity_whole check (quantity = trunc(quantity)),
  constraint sale_lines_quantity_max check (quantity <= 9007199254740991),
  constraint sale_lines_charged_unit_price_nonnegative check (charged_unit_price >= 0),
  constraint sale_lines_charged_unit_price_whole
    check (charged_unit_price = trunc(charged_unit_price)),
  constraint sale_lines_charged_unit_price_max check (charged_unit_price <= 9007199254740991)
);

create index sale_lines_sale_id_idx on public.sale_lines (sale_id);
create index sale_lines_item_id_idx on public.sale_lines (item_id);

-- Caller identity for a sale. Runs before the table constraints are checked,
-- and before the conflict check of `on conflict do nothing`.
create function public.sales_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    -- Signed-in caller: the client-sent cashier_id and created_at are ignored.
    -- Service-key and seed inserts (no user) keep the supplied values.
    new.cashier_id := auth.uid();
    new.created_at := now();
  end if;
  return new;
end;
$$;

create trigger sales_before_insert
  before insert on public.sales
  for each row execute function public.sales_before_insert();

-- A signed-in caller may only add lines to their own sales. This runs before
-- the conflict check, so a line re-sent by a signed-in cashier who does not own
-- the sale is rejected with 42501 rather than silently ignored.
-- A caller with no user (service key, seed) may add lines to any sale.
-- A sale_id that is not in sales is left for the foreign key to reject (23503).
create function public.sale_lines_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  sale_cashier uuid;
begin
  if auth.uid() is not null then
    select s.cashier_id into sale_cashier from public.sales s where s.id = new.sale_id;
    if found and sale_cashier is distinct from auth.uid() then
      raise exception 'sale belongs to another cashier' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger sale_lines_before_insert
  before insert on public.sale_lines
  for each row execute function public.sale_lines_before_insert();

-- Append-only: UPDATE and DELETE (row triggers) and TRUNCATE (statement trigger)
-- always fail, even for a no-op update and for the table owner.
create function public.prevent_sales_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '23000';
end;
$$;

create trigger sales_append_only
  before update or delete on public.sales
  for each row execute function public.prevent_sales_change();
create trigger sales_no_truncate
  before truncate on public.sales
  for each statement execute function public.prevent_sales_change();
create trigger sale_lines_append_only
  before update or delete on public.sale_lines
  for each row execute function public.prevent_sales_change();
create trigger sale_lines_no_truncate
  before truncate on public.sale_lines
  for each statement execute function public.prevent_sales_change();

-- `enable always` so the triggers also fire under session_replication_role = replica.
alter table public.sales enable always trigger sales_append_only;
alter table public.sales enable always trigger sales_no_truncate;
alter table public.sale_lines enable always trigger sale_lines_append_only;
alter table public.sale_lines enable always trigger sale_lines_no_truncate;

revoke all on function public.sales_before_insert() from public, anon, authenticated;
revoke all on function public.sale_lines_before_insert() from public, anon, authenticated;
revoke all on function public.prevent_sales_change() from public, anon, authenticated;

-- What this cannot prevent: the table owner or a superuser can still drop the
-- triggers or the tables. That is controlled by who holds those credentials,
-- not by this migration.

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.sales enable row level security;
alter table public.sale_lines enable row level security;

revoke all on table public.sales from public, anon, authenticated;
revoke all on table public.sale_lines from public, anon, authenticated;
