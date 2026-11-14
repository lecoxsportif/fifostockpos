-- Purchase submissions (issue #8).
-- Buyer restock entries, stored as pending until the Admin approves or rejects them.
-- The client supplies the id, so a phone can re-send a submission safely:
-- clients must insert with `on conflict (id) do nothing`.
-- Column names match the DB: comments in packages/shared/src/purchase-submission.ts.
-- Access policies come with #16; until then nobody but the service key can touch it.

create type public.purchase_mode as enum ('melchior', 'makola');
create type public.submission_status as enum ('pending', 'approved', 'rejected');

create table public.purchase_submissions (
  -- Supplied by the client, deliberately no default.
  id uuid primary key,
  mode public.purchase_mode not null,
  item_id uuid not null references public.items (id) on delete restrict,
  -- numeric rather than integer: Postgres silently rounds a decimal literal
  -- assigned to an integer column, and the whole-number checks below reject it instead.
  quantity numeric not null,
  -- Whole pesewas. For makola it is calculated by the trigger below.
  unit_cost numeric not null,
  total_paid numeric,
  photo_path text,
  buyer_id uuid not null references public.profiles (id),
  captured_at timestamptz not null,
  gps_latitude double precision,
  gps_longitude double precision,
  status public.submission_status not null default 'pending',
  rejection_reason text,
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  constraint purchase_submissions_quantity_min check (quantity >= 1),
  constraint purchase_submissions_quantity_whole check (quantity = trunc(quantity)),
  constraint purchase_submissions_quantity_max check (quantity <= 9007199254740991),
  constraint purchase_submissions_unit_cost_nonnegative check (unit_cost >= 0),
  constraint purchase_submissions_unit_cost_whole check (unit_cost = trunc(unit_cost)),
  constraint purchase_submissions_unit_cost_max check (unit_cost <= 9007199254740991),
  constraint purchase_submissions_total_paid_nonnegative check (total_paid >= 0),
  constraint purchase_submissions_total_paid_whole check (total_paid = trunc(total_paid)),
  constraint purchase_submissions_total_paid_max check (total_paid <= 9007199254740991),
  constraint purchase_submissions_photo_path_not_blank
    check (photo_path is null or photo_path !~ '^\s*$'),
  constraint purchase_submissions_makola_total_paid
    check (mode <> 'makola' or total_paid is not null),
  constraint purchase_submissions_makola_photo_path
    check (mode <> 'makola' or photo_path is not null),
  -- Rejected needs a real reason; any other status must have none (null, not '').
  constraint purchase_submissions_rejection_reason
    check (
      (status = 'rejected' and rejection_reason is not null and rejection_reason !~ '^\s*$')
      or (status <> 'rejected' and rejection_reason is null)
    ),
  -- NaN sorts above every number in Postgres, so the upper bounds reject it too.
  constraint purchase_submissions_gps_latitude_range
    check (gps_latitude >= -90 and gps_latitude <= 90),
  constraint purchase_submissions_gps_longitude_range
    check (gps_longitude >= -180 and gps_longitude <= 180),
  constraint purchase_submissions_gps_both_or_neither
    check ((gps_latitude is null) = (gps_longitude is null))
);

create index purchase_submissions_item_id_idx on public.purchase_submissions (item_id);
create index purchase_submissions_buyer_id_idx on public.purchase_submissions (buyer_id);

-- Runs before the table constraints are checked.
create function public.purchase_submissions_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.buyer_id is distinct from old.buyer_id then
      raise exception 'buyer_id cannot be changed' using errcode = '23000';
    end if;
  elsif auth.uid() is not null then
    -- Signed-in caller: the client-sent buyer_id is ignored.
    -- Service-key and seed inserts (no user) keep the supplied one.
    new.buyer_id := auth.uid();
  end if;

  -- Makola: unit cost = total_paid / quantity, rounded half up to a whole pesewa.
  -- Matches makolaUnitCost in packages/shared/src/purchase-submission.ts.
  -- Invalid input (null total, quantity below 1) is left for the constraints to reject.
  if new.mode = 'makola' and new.total_paid is not null and new.quantity >= 1 then
    new.unit_cost := floor((2 * new.total_paid + new.quantity) / (2 * new.quantity));
  end if;

  return new;
end;
$$;

create trigger purchase_submissions_before_write
  before insert or update on public.purchase_submissions
  for each row execute function public.purchase_submissions_before_write();

revoke all on function public.purchase_submissions_before_write() from public, anon, authenticated;

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.purchase_submissions enable row level security;

revoke all on table public.purchase_submissions from public, anon, authenticated;
