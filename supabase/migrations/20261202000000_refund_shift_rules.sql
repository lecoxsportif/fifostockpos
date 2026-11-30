-- #112: a refund belongs to one shift (refunds.shift_id), the shift of the sale it refunds,
-- and a Cashier's refund is accepted only if that shift was open at the refund's device_time.
-- Shift cash totals subtract each refund from exactly that shift.
--
-- Replaced rule: until now shift_totals attributed a refund to the shift of refunds.cashier_id
-- with the greatest opened_at at or before device_time (time based, wrong for a refund synced
-- late and for a refund of an old sale). It now uses refunds.shift_id = p_shift_id only.
--
-- Existing rows: the product has not shipped, so no production data is assumed. The column is
-- nullable and every existing refund keeps a null shift_id, so it counts in no shift. Admin
-- refunds and service-key refunds without a shift also stay null (#70, option A).
alter table public.refunds
  add column shift_id uuid references public.shifts (id) on delete restrict;

create index refunds_shift_id_idx on public.refunds (shift_id);

-- shift_id is deliberately not in the insert grant of authenticated (#16): it is set by the
-- trigger below, never by a phone.

-- Same as before (#14), plus the shift rule. It stays BEFORE INSERT, so a rejected refund never
-- reaches the AFTER INSERT stock trigger (no flag, allocation or stock change).
-- Order: 1. authorization (42501, also for a re-sent id), 2. a refund id that already exists
-- returns early (a re-send stays a silent no-op even if the shift closed since and the
-- re-sent device_time is outside the window), 3. the shift rule.
-- Signed-in Admin: shift_id := null, no shift rule. Signed-in Cashier: shift_id := the shift
-- of the sale the line belongs to, and device_time must be >= opened_at and, when the shift
-- is closed, <= closed_at (both inclusive, as stored, no clock-drift tolerance) or 23514. An
-- open shift has no upper bound. A refund of an earlier shift therefore fails once that shift
-- is closed and device_time is later. No signed-in user (service key, seed): no shift rule and
-- shift_id keeps the supplied value; the foreign key still applies (23503).
-- An unknown sale_line_id is left for the foreign key (23503).
-- The shift row is read `for share` so a concurrent close_shift (which locks it `for update`)
-- either waits for this refund to commit or sees it in its totals.
-- security definer: Cashiers have no select on shifts or sales.
create or replace function public.refunds_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale_cashier uuid;
  sale_shift uuid;
  sh public.shifts;
begin
  if auth.uid() is not null then
    select s.cashier_id, s.shift_id into sale_cashier, sale_shift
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
    new.shift_id := null;

    if found and public.current_app_role() is distinct from 'admin' then
      if exists (select 1 from public.refunds r where r.id = new.id) then
        return new;
      end if;

      new.shift_id := sale_shift;

      select * into sh from public.shifts s where s.id = sale_shift for share;
      if found and (
        new.device_time < sh.opened_at
        or (sh.closed_at is not null and new.device_time > sh.closed_at)
      ) then
        raise exception 'refund device_time is outside the shift window'
          using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- Refund part replaced (see the top of this file); the sale part, the numeric handling and
-- trunc are as in 20261114080000_shifts.sql.
create or replace function public.shift_totals(p_shift_id uuid)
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
    from public.refunds r
    join public.sale_lines sl on sl.id = r.sale_line_id
    where r.shift_id = p_shift_id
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
revoke all on function public.refunds_before_insert() from public, anon, authenticated;
