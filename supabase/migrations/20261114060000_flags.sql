-- Flags: the Admin's review inbox (issue #13).
-- Every sale line charged at a price different from the batch price it was taken from
-- raises one price_variance flag; every sale line that sold stock that did not exist
-- raises one oversell flag. Both are raised by a trigger in the same transaction as the
-- line. An active Admin closes a flag with resolve_flag. Flags are append-only: they can
-- never be deleted, and the only update is open -> resolved.
-- Who may read flags (policies) comes with #16; until then nobody but the service key
-- can touch the table.

create type public.flag_type as enum
  ('refund', 'price_variance', 'cash_variance', 'oversell', 'photo_suspect');
create type public.flag_reference_type as enum
  ('sale_line', 'refund', 'shift', 'submission');
create type public.flag_status as enum ('open', 'resolved');

create table public.flags (
  id uuid primary key default gen_random_uuid(),
  type public.flag_type not null,
  reference_type public.flag_reference_type not null,
  -- NO foreign key: reference_id points at a different table depending on
  -- reference_type, and a column can reference only one table. Integrity is handled by:
  --  (a) the check flags_reference_type_matches_type below pairs reference_type with type;
  --  (b) only trusted code creates flags (the security definer trigger below and, later,
  --      the functions of #14, #15 and #20); no role has insert privilege;
  --  (c) the referenced sale_lines row is append-only (#11), so a flag for a sale line
  --      can never point at a vanished row.
  reference_id uuid not null,
  details jsonb not null,
  status public.flag_status not null default 'open',
  resolved_by uuid references public.profiles (id) on delete restrict,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz not null default now(),
  constraint flags_details_is_object check (jsonb_typeof(details) = 'object'),
  constraint flags_reference_type_matches_type check (
    (type in ('price_variance', 'oversell') and reference_type = 'sale_line')
    or (type = 'refund' and reference_type = 'refund')
    or (type = 'cash_variance' and reference_type = 'shift')
    or (type = 'photo_suspect' and reference_type = 'submission')
  ),
  -- Blank = matches ^\s*$, same test as reject_submission. The note is stored as given.
  constraint flags_resolution_consistent check (
    (status = 'open'
      and resolved_by is null and resolved_at is null and resolution_note is null)
    or (status = 'resolved'
      and resolved_by is not null and resolved_at is not null
      and resolution_note is not null and resolution_note !~ '^\s*$')
  )
);

create index flags_reference_idx on public.flags (reference_type, reference_id);
create index flags_status_created_at_idx on public.flags (status, created_at);

-- One flag per sale line and type for the two automatic types. #14, #15 and #20 decide
-- their own uniqueness.
create unique index flags_one_per_line_and_type
  on public.flags (type, reference_type, reference_id)
  where type in ('price_variance', 'oversell');

-- Raises the flags of a new sale line. Runs AFTER INSERT on sale_lines, so the line is
-- complete: allocations and shortfall exist already.
--
-- ORDER DEPENDS ON THE TRIGGER NAME: Postgres fires the triggers of one event in
-- alphabetical order by name. sale_lines_raise_flags sorts after sale_lines_allocate
-- (#12), so the allocations and the shortfall of the line exist when this runs. Do not
-- rename it to something that sorts before 'sale_lines_allocate'.
-- It sits on sale_lines, not on the two #12 tables, because the allocation trigger
-- inserts one allocation at a time: a trigger there could not see the whole line and
-- could not make one flag per line.
--
-- An after-row trigger does not fire for a row skipped by `on conflict (id) do nothing`,
-- so a re-sent line raises nothing. security definer: it inserts into flags while all
-- privileges on it are revoked. It does not look at auth.uid(): every caller gets the
-- same flags.
create function public.sale_lines_raise_flags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  differing jsonb;
  missing numeric;
begin
  -- Only allocated units are compared; shortfall units have no expected price.
  select jsonb_agg(
    jsonb_build_object(
      'batch_id', a.batch_id,
      'quantity', a.quantity,
      'unit_price_expected', a.unit_price_expected
    ) order by b.approved_at, b.id
  )
  into differing
  from public.sale_line_allocations a
  join public.inventory_batches b on b.id = a.batch_id
  where a.sale_line_id = new.id
    and a.unit_price_expected <> new.charged_unit_price;

  if differing is not null then
    insert into public.flags (type, reference_type, reference_id, details)
    values (
      'price_variance', 'sale_line', new.id,
      jsonb_build_object(
        'charged_unit_price', new.charged_unit_price,
        'allocations', differing
      )
    );
  end if;

  select s.quantity into missing
  from public.sale_line_shortfalls s
  where s.sale_line_id = new.id;

  if found then
    insert into public.flags (type, reference_type, reference_id, details)
    values (
      'oversell', 'sale_line', new.id,
      jsonb_build_object('missing_quantity', missing)
    );
  end if;

  return null;
end;
$$;

create trigger sale_lines_raise_flags
  after insert on public.sale_lines
  for each row execute function public.sale_lines_raise_flags();

-- Append-only. Delete and truncate always fail: reuse prevent_sales_change, which
-- reports '<table> is append-only' with 23000.
create trigger flags_no_delete
  before delete on public.flags
  for each row execute function public.prevent_sales_change();
create trigger flags_no_truncate
  before truncate on public.flags
  for each statement execute function public.prevent_sales_change();

-- The only allowed update: an open flag becomes resolved, changing nothing but status,
-- resolved_by, resolved_at and resolution_note. Fails 23000 for every other update,
-- even for the table owner. Runs before the table checks, so it decides first.
create function public.prevent_flags_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'open'
    and new.status = 'resolved'
    and new.id = old.id
    and new.type = old.type
    and new.reference_type = old.reference_type
    and new.reference_id = old.reference_id
    and new.details = old.details
    and new.created_at = old.created_at
  then
    return new;
  end if;
  raise exception 'flags is append-only: only an open flag can be resolved'
    using errcode = '23000';
end;
$$;

create trigger flags_guard_update
  before update on public.flags
  for each row execute function public.prevent_flags_change();

-- `enable always` so the triggers also fire under session_replication_role = replica;
-- the flag trigger too, so a flag cannot be skipped silently.
alter table public.sale_lines enable always trigger sale_lines_raise_flags;
alter table public.flags enable always trigger flags_no_delete;
alter table public.flags enable always trigger flags_no_truncate;
alter table public.flags enable always trigger flags_guard_update;

revoke all on function public.sale_lines_raise_flags() from public, anon, authenticated;
revoke all on function public.prevent_flags_change() from public, anon, authenticated;

-- Closes a flag. Same pattern as reject_submission: admin check first, then 22023,
-- P0002 and 55000. resolved_by is always the caller; it is never an argument.
create function public.resolve_flag(flag_id uuid, note text)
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
end;
$$;

revoke all on function public.resolve_flag(uuid, text) from public, anon;
grant execute on function public.resolve_flag(uuid, text) to authenticated;

-- No policies yet (#16): row-level security on and all privileges revoked.
alter table public.flags enable row level security;
revoke all on table public.flags from public, anon, authenticated;
