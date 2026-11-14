-- Shifts and the blind cash count (issue #15).
-- A cashier opens a shift with a plain insert (client uuid, `on conflict (id) do nothing`)
-- and closes it with close_shift, giving only the cash they counted. The server then works
-- out the expected cash, the variance and the card / Mobile Money totals. The cashier can
-- never read any of those numbers, before or after closing: `shifts` itself is closed to
-- every API role and the cashier reads only the view my_shifts, which has no such columns.
-- An Admin reads admin_shifts and can recalculate a closed shift after late-synced sales.
-- Policies and the cashiers' insert privilege come with #16.
--
-- Sales belong to a shift by sales.shift_id (never by device_time), so a late-synced sale
-- is counted by recalculate_shift. The foreign key sales.shift_id -> shifts and the
-- same-cashier rules on sales are #107; shift rules on refunds are #112. This migration
-- does not touch sales, sale_lines or refunds.

create table public.shifts (
  -- Supplied by the client, deliberately no default.
  id uuid primary key,
  cashier_id uuid not null references public.profiles (id) on delete restrict,
  -- The client's device time (a shift can be opened offline), stored as sent: it is not
  -- compared with now() because phone clocks drift.
  opened_at timestamptz not null,
  -- numeric rather than integer: Postgres silently rounds a decimal literal assigned to
  -- an integer column, and the whole-number checks below reject it instead.
  -- Whole pesewas.
  opening_float numeric not null,
  -- Server time, set by close_shift: greatest(now(), opened_at).
  closed_at timestamptz,
  -- The blind count, sent by the cashier at close.
  counted_cash numeric,
  -- Worked out by the server. These four may be negative (refunds can exceed sales).
  expected_cash numeric,
  cash_variance numeric,
  card_total numeric,
  mobile_money_total numeric,
  -- Set by recalculate_shift when it changed something.
  recalculated_at timestamptz,
  created_at timestamptz not null default now(),
  -- Same bound as the shared schemas (Number.MAX_SAFE_INTEGER).
  -- NaN sorts above every number in Postgres, so the upper bounds reject it too.
  constraint shifts_opening_float_nonnegative check (opening_float >= 0),
  constraint shifts_opening_float_whole check (opening_float = trunc(opening_float)),
  constraint shifts_opening_float_max check (opening_float <= 9007199254740991),
  constraint shifts_counted_cash_nonnegative check (counted_cash >= 0),
  constraint shifts_counted_cash_whole check (counted_cash = trunc(counted_cash)),
  constraint shifts_counted_cash_max check (counted_cash <= 9007199254740991),
  constraint shifts_expected_cash_whole check (expected_cash = trunc(expected_cash)),
  constraint shifts_cash_variance_whole check (cash_variance = trunc(cash_variance)),
  constraint shifts_card_total_whole check (card_total = trunc(card_total)),
  constraint shifts_mobile_money_total_whole
    check (mobile_money_total = trunc(mobile_money_total)),
  constraint shifts_cash_variance_is_difference
    check (cash_variance = counted_cash - expected_cash),
  constraint shifts_closed_after_opened check (closed_at >= opened_at),
  -- Open or closed together: an open shift has no results; a closed one has all five.
  constraint shifts_open_or_closed check (
    (closed_at is null
      and counted_cash is null and expected_cash is null and cash_variance is null
      and card_total is null and mobile_money_total is null and recalculated_at is null)
    or (closed_at is not null
      and counted_cash is not null and expected_cash is not null
      and cash_variance is not null and card_total is not null
      and mobile_money_total is not null)
  )
);

-- Refund attribution (shift of a cashier at a time) looks shifts up by cashier and time.
create index shifts_cashier_id_opened_at_idx on public.shifts (cashier_id, opened_at);

-- One open shift per cashier. A re-sent insert with `on conflict (id) do nothing` hits the
-- id conflict first, so it never reaches this index.
create unique index shifts_one_open_per_cashier
  on public.shifts (cashier_id) where closed_at is null;

-- One cash_variance flag per shift, ever. #13's index only covers price_variance and
-- oversell, #14's only refunds.
create unique index flags_one_per_shift
  on public.flags (reference_id) where type = 'cash_variance';

-- Caller identity and the open-row rule. Runs BEFORE INSERT, so before the table
-- constraints and before the conflict check of `on conflict (id) do nothing`.
-- Signed-in caller: cashier_id and created_at are set by the server, client values are
-- ignored. Service-key and seed inserts (no user) keep the supplied values (same rule as
-- sales_before_insert). For every caller the row must be open: a shift is closed only by
-- close_shift.
create function public.shifts_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.cashier_id := auth.uid();
    new.created_at := now();
  end if;

  if new.closed_at is not null
    or new.counted_cash is not null
    or new.expected_cash is not null
    or new.cash_variance is not null
    or new.card_total is not null
    or new.mobile_money_total is not null
    or new.recalculated_at is not null
  then
    raise exception 'a shift must be inserted open' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger shifts_before_insert
  before insert on public.shifts
  for each row execute function public.shifts_before_insert();

-- Delete and truncate always fail: reuse prevent_sales_change, which reports
-- '<table> is append-only' with 23000.
create trigger shifts_no_delete
  before delete on public.shifts
  for each row execute function public.prevent_sales_change();
create trigger shifts_no_truncate
  before truncate on public.shifts
  for each statement execute function public.prevent_sales_change();

-- The only allowed updates, for every caller and even the table owner (23000 otherwise):
--  - an open shift becomes closed: the six result columns are set, nothing else changes
--    (recalculated_at stays null);
--  - on a closed shift only expected_cash, cash_variance, card_total, mobile_money_total
--    and recalculated_at change (recalculate_shift).
-- Runs before the table checks, so it decides first.
create function public.shifts_guard_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
    or new.cashier_id is distinct from old.cashier_id
    or new.opened_at is distinct from old.opened_at
    or new.opening_float is distinct from old.opening_float
    or new.created_at is distinct from old.created_at
  then
    raise exception 'shifts: id, cashier_id, opened_at, opening_float and created_at never change'
      using errcode = '23000';
  end if;

  if old.closed_at is null then
    if new.closed_at is not null
      and new.counted_cash is not null
      and new.expected_cash is not null
      and new.cash_variance is not null
      and new.card_total is not null
      and new.mobile_money_total is not null
      and new.recalculated_at is null
    then
      return new;
    end if;
    raise exception 'shifts: an open shift can only be closed' using errcode = '23000';
  end if;

  if new.closed_at is distinct from old.closed_at
    or new.counted_cash is distinct from old.counted_cash
  then
    raise exception 'shifts: a closed shift keeps its closed_at and counted_cash'
      using errcode = '23000';
  end if;
  return new;
end;
$$;

create trigger shifts_guard_update
  before update on public.shifts
  for each row execute function public.shifts_guard_update();

-- `enable always` so the triggers also fire under session_replication_role = replica.
alter table public.shifts enable always trigger shifts_before_insert;
alter table public.shifts enable always trigger shifts_no_delete;
alter table public.shifts enable always trigger shifts_no_truncate;
alter table public.shifts enable always trigger shifts_guard_update;

revoke all on function public.shifts_before_insert() from public, anon, authenticated;
revoke all on function public.shifts_guard_update() from public, anon, authenticated;

-- What this cannot prevent: the table owner or a superuser can still drop the triggers or
-- the table, and the service key can still make an allowed-shape update directly.

-- The one place that works out a shift's money, used by close_shift and recalculate_shift.
-- Sale value: per payment method, the sum of quantity * charged_unit_price over the lines of
-- the sales whose shift_id is this shift (whenever they were synced; no time window, no
-- cashier filter). Allocations are not used: oversold units were still paid for.
-- Refund value: quantity * the line's charged_unit_price, per refund_method. Until #112
-- adds a shift column to refunds, a refund belongs to the shift of refunds.cashier_id with
-- the greatest opened_at at or before the refund's device_time (ties: larger id); with no
-- such shift it counts nowhere. #112 changes this in one place, here.
-- Expected cash = opening_float + cash sales - cash refunds. Card and Mobile Money totals
-- are sales minus refunds of that method.
create function public.shift_totals(p_shift_id uuid)
returns table (expected_cash numeric, card_total numeric, mobile_money_total numeric)
language sql
stable
security definer
set search_path = ''
as $$
  with sale_values as (
    select s.payment_method as method, sum(sl.quantity * sl.charged_unit_price) as value
    from public.sales s
    join public.sale_lines sl on sl.sale_id = s.id
    where s.shift_id = p_shift_id
    group by s.payment_method
  ),
  refund_values as (
    select r.refund_method as method, sum(r.quantity * sl.charged_unit_price) as value
    from public.shifts me
    join public.refunds r on r.cashier_id = me.cashier_id
    join public.sale_lines sl on sl.id = r.sale_line_id
    where me.id = p_shift_id
      and (
        select x.id from public.shifts x
        where x.cashier_id = r.cashier_id and x.opened_at <= r.device_time
        order by x.opened_at desc, x.id desc
        limit 1
      ) = p_shift_id
    group by r.refund_method
  )
  select
    trunc(me.opening_float
      + coalesce((select v.value from sale_values v where v.method = 'cash'), 0)
      - coalesce((select v.value from refund_values v where v.method = 'cash'), 0)),
    trunc(coalesce((select v.value from sale_values v where v.method = 'card'), 0)
      - coalesce((select v.value from refund_values v where v.method = 'card'), 0)),
    trunc(coalesce((select v.value from sale_values v where v.method = 'mobile_money'), 0)
      - coalesce((select v.value from refund_values v where v.method = 'mobile_money'), 0))
  from public.shifts me
  where me.id = p_shift_id
$$;

revoke all on function public.shift_totals(uuid) from public, anon, authenticated;

-- Raises the cash_variance flag of a shift unless it already has one. details are a
-- snapshot of the numbers at that moment. An existing flag is never touched (#117).
create function public.raise_cash_variance_flag(
  p_shift_id uuid, p_counted numeric, p_expected numeric, p_variance numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_variance <> 0 and not exists (
    select 1 from public.flags f
    where f.type = 'cash_variance' and f.reference_id = p_shift_id
  ) then
    insert into public.flags (type, reference_type, reference_id, details)
    values (
      'cash_variance', 'shift', p_shift_id,
      jsonb_build_object(
        'counted_cash', p_counted,
        'expected_cash', p_expected,
        'cash_variance', p_variance
      )
    );
  end if;
end;
$$;

revoke all on function public.raise_cash_variance_flag(uuid, numeric, numeric, numeric)
  from public, anon, authenticated;

-- close_shift returns only these two columns: nothing the cashier must not see.
-- A composite type rather than `returns table`: an output column named shift_id would make
-- every use of the argument shift_id ambiguous inside the function.
create type public.close_shift_result as (shift_id uuid, closed_at timestamptz);

-- Closes the caller's own shift. Order of checks: 42501 (not signed in, inactive or
-- without a role; this includes the service key), 22023 (bad arguments), P0002 (unknown
-- shift), 42501 (another cashier's shift, an Admin included), then the closed-shift rules.
-- The shift row is locked first (`for update`), so two concurrent closes yield one flag.
-- Retrying with the same counted_cash on a closed shift returns the first closed_at and
-- changes nothing: a phone can re-send the close safely. A different counted_cash fails
-- 55000. Closing while a sale's lines have not synced yet is allowed; recalculate_shift
-- covers it later.
create function public.close_shift(shift_id uuid, counted_cash numeric)
returns public.close_shift_result
language plpgsql
security definer
set search_path = ''
as $$
declare
  sh public.shifts;
  t record;
  counted numeric;
  closed timestamptz;
begin
  if public.current_app_role() is null then
    raise exception 'only a signed-in user with a role can close a shift' using errcode = '42501';
  end if;

  if shift_id is null or counted_cash is null then
    raise exception 'shift_id and counted_cash are required' using errcode = '22023';
  end if;

  -- NaN is above every number, so the upper bound rejects it.
  if counted_cash < 0 or counted_cash <> trunc(counted_cash) or counted_cash > 9007199254740991 then
    raise exception 'counted_cash must be a whole number from 0 to 9007199254740991'
      using errcode = '22023';
  end if;

  select * into sh from public.shifts s where s.id = shift_id for update;

  if not found then
    raise exception 'shift % not found', shift_id using errcode = 'P0002';
  end if;

  if sh.cashier_id is distinct from auth.uid() then
    raise exception 'a shift can only be closed by its own cashier' using errcode = '42501';
  end if;

  if sh.closed_at is not null then
    if sh.counted_cash = counted_cash then
      return (sh.id, sh.closed_at)::public.close_shift_result;
    end if;
    raise exception 'shift is already closed' using errcode = '55000';
  end if;

  select * into t from public.shift_totals(shift_id);

  -- trunc normalises 13500.0 to 13500, so the flag details are clean whole numbers.
  counted := trunc(counted_cash);
  closed := greatest(now(), sh.opened_at);

  update public.shifts s
  set closed_at = closed,
      counted_cash = counted,
      expected_cash = t.expected_cash,
      cash_variance = counted - t.expected_cash,
      card_total = t.card_total,
      mobile_money_total = t.mobile_money_total
  where s.id = shift_id;

  perform public.raise_cash_variance_flag(
    shift_id, counted, t.expected_cash, counted - t.expected_cash);

  return (shift_id, closed)::public.close_shift_result;
end;
$$;

revoke all on function public.close_shift(uuid, numeric) from public, anon;
grant execute on function public.close_shift(uuid, numeric) to authenticated;

-- Recalculates a closed shift after late-synced sales or refunds. Active Admin only (the
-- result shows the totals). counted_cash and closed_at never change. Raises the first
-- cash_variance flag if the shift has none and the new variance is not 0; it never edits,
-- replaces or reopens an existing flag (refreshing flags is #117).
create function public.recalculate_shift(shift_id uuid)
returns table (
  expected_cash numeric,
  cash_variance numeric,
  card_total numeric,
  mobile_money_total numeric,
  changed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  sh public.shifts;
  t record;
  new_variance numeric;
  did_change boolean;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can recalculate a shift' using errcode = '42501';
  end if;

  if shift_id is null then
    raise exception 'shift_id is required' using errcode = '22023';
  end if;

  select * into sh from public.shifts s where s.id = shift_id for update;

  if not found then
    raise exception 'shift % not found', shift_id using errcode = 'P0002';
  end if;

  if sh.closed_at is null then
    raise exception 'shift is not closed' using errcode = '55000';
  end if;

  select * into t from public.shift_totals(shift_id);
  new_variance := sh.counted_cash - t.expected_cash;

  did_change := sh.expected_cash is distinct from t.expected_cash
    or sh.cash_variance is distinct from new_variance
    or sh.card_total is distinct from t.card_total
    or sh.mobile_money_total is distinct from t.mobile_money_total;

  if did_change then
    update public.shifts s
    set expected_cash = t.expected_cash,
        cash_variance = new_variance,
        card_total = t.card_total,
        mobile_money_total = t.mobile_money_total,
        recalculated_at = now()
    where s.id = shift_id;
  end if;

  perform public.raise_cash_variance_flag(
    shift_id, sh.counted_cash, t.expected_cash, new_variance);

  return query select t.expected_cash, new_variance, t.card_total, t.mobile_money_total,
    did_change;
end;
$$;

revoke all on function public.recalculate_shift(uuid) from public, anon;
grant execute on function public.recalculate_shift(uuid) to authenticated;

-- No policies yet (#16): row-level security on and all privileges revoked. Never
-- `force row level security`: the two views below read the table with the owner's rights.
alter table public.shifts enable row level security;
revoke all on table public.shifts from public, anon, authenticated;

-- The only two read paths. Admin and Cashier are both the database role `authenticated`,
-- so column grants cannot tell them apart and a row policy cannot hide columns: views
-- with the owner's rights (the default) and security_barrier decide who sees what.
-- A cashier's own shifts, without expected_cash, cash_variance, card_total and
-- mobile_money_total.
create view public.my_shifts with (security_barrier = true) as
  select s.id, s.opened_at, s.opening_float, s.closed_at, s.counted_cash, s.created_at
  from public.shifts s
  where s.cashier_id = auth.uid()
    and public.current_app_role() is not null;

-- Everything, for an active Admin only.
create view public.admin_shifts with (security_barrier = true) as
  select s.*
  from public.shifts s
  where public.current_app_role() = 'admin';

revoke all on table public.my_shifts from public, anon, authenticated;
revoke all on table public.admin_shifts from public, anon, authenticated;
grant select on public.my_shifts to authenticated;
grant select on public.admin_shifts to authenticated;
