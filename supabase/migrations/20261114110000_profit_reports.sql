-- Profit reports (issue #18).
-- Two Admin-only functions return revenue, refunds, cost of goods sold (COGS), gross profit
-- and margin: admin_profit_report per day, week, month or whole range, and
-- admin_profit_report_items per item. Nothing is stored: no table, view or type is added.
--
-- Dates. A sale is dated by sales.device_time and a refund by its OWN refunds.device_time
-- (not the original sale's date, not created_at). A refund of a sale from before the range
-- counts in the range; one made after the range does not. Dates are Ghana calendar dates.
-- Ghana is GMT/UTC+0 all year with no daylight saving, so the date of a timestamp is
-- (device_time at time zone 'UTC')::date and the result never depends on the session time
-- zone. Both ends of the range are inclusive. The filters are written as range bounds on
-- the timestamptz column so that sales_device_time_idx and refunds_device_time_idx can be
-- used.
--
-- Money is whole pesewas in numeric (sums cannot overflow). Cost always comes from the
-- unit_cost stored in sale_line_allocations at sale time, never from inventory_batches
-- and never as an average:
--   gross_sales = sum(line quantity x charged_unit_price) of sales in the range
--   refunds     = sum(refund quantity x the line's charged_unit_price), positive
--   revenue     = gross_sales - refunds (may be negative); the three methods add up to it
--   cogs        = allocated cost of sales - allocated cost of refunds (may be negative);
--                 refunded oversold units (null sale_line_allocation_id) subtract nothing
--   oversold_units = shortfall units sold - oversold units refunded (net): the units whose
--                 cost is still unknown (their cost is #111)
--   margin_percent = round(gross_profit * 100 / revenue, 1), 0 when revenue <= 0
-- In the functions every column is qualified: the output names of `returns table` are
-- variables in plpgsql.

create index refunds_device_time_idx on public.refunds (device_time);

create function public.admin_profit_report(period text, start_date date, end_date date)
returns table (
  period_start date,
  period_end date,
  gross_sales numeric,
  refunds numeric,
  revenue numeric,
  revenue_cash numeric,
  revenue_card numeric,
  revenue_mobile_money numeric,
  cogs numeric,
  gross_profit numeric,
  margin_percent numeric,
  oversold_units numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can read the profit report' using errcode = '42501';
  end if;

  if period is null or start_date is null or end_date is null then
    raise exception 'period, start_date and end_date are required' using errcode = '22023';
  end if;

  if period not in ('day', 'week', 'month', 'range') then
    raise exception 'period must be day, week, month or range' using errcode = '22023';
  end if;

  if end_date < start_date then
    raise exception 'end_date must not be before start_date' using errcode = '22023';
  end if;

  if start_date < date '2000-01-01' or end_date > date '2100-12-31' then
    raise exception 'dates must be between 2000-01-01 and 2100-12-31' using errcode = '22023';
  end if;

  if end_date - start_date + 1 > 1000 then
    raise exception 'the range must not be longer than 1000 days' using errcode = '22023';
  end if;

  return query
  with sale_events as (
    select
      (s.device_time at time zone 'UTC')::date as e_date,
      sl.quantity * sl.charged_unit_price as e_gross,
      0::numeric as e_refund,
      case when s.payment_method = 'cash' then sl.quantity * sl.charged_unit_price else 0 end as e_cash,
      case when s.payment_method = 'card' then sl.quantity * sl.charged_unit_price else 0 end as e_card,
      case when s.payment_method = 'mobile_money' then sl.quantity * sl.charged_unit_price else 0 end as e_mm,
      coalesce((select sum(a.quantity * a.unit_cost)
        from public.sale_line_allocations a where a.sale_line_id = sl.id), 0) as e_cogs,
      coalesce((select sum(f.quantity)
        from public.sale_line_shortfalls f where f.sale_line_id = sl.id), 0) as e_over
    from public.sales s
    join public.sale_lines sl on sl.sale_id = s.id
    where s.device_time >= start_date::timestamp at time zone 'UTC'
      and s.device_time < (end_date + 1)::timestamp at time zone 'UTC'
  ),
  refund_events as (
    select
      (r.device_time at time zone 'UTC')::date as e_date,
      0::numeric as e_gross,
      r.quantity * sl.charged_unit_price as e_refund,
      case when r.refund_method = 'cash' then -(r.quantity * sl.charged_unit_price) else 0 end as e_cash,
      case when r.refund_method = 'card' then -(r.quantity * sl.charged_unit_price) else 0 end as e_card,
      case when r.refund_method = 'mobile_money' then -(r.quantity * sl.charged_unit_price) else 0 end as e_mm,
      -coalesce((select sum(ra.quantity * a.unit_cost)
        from public.refund_allocations ra
        join public.sale_line_allocations a on a.id = ra.sale_line_allocation_id
        where ra.refund_id = r.id), 0) as e_cogs,
      -coalesce((select sum(ra.quantity)
        from public.refund_allocations ra
        where ra.refund_id = r.id and ra.sale_line_allocation_id is null), 0) as e_over
    from public.refunds r
    join public.sale_lines sl on sl.id = r.sale_line_id
    where r.device_time >= start_date::timestamp at time zone 'UTC'
      and r.device_time < (end_date + 1)::timestamp at time zone 'UTC'
  ),
  events as (
    select * from sale_events
    union all
    select * from refund_events
  ),
  buckets as (
    select distinct
      case period
        when 'day' then d::date
        when 'week' then date_trunc('week', d)::date
        when 'month' then date_trunc('month', d)::date
        else start_date
      end as b_start
    from generate_series(start_date::timestamp, end_date::timestamp, interval '1 day') d
  ),
  totals as (
    select
      bk.b_start,
      case period
        when 'day' then bk.b_start
        when 'week' then bk.b_start + 6
        when 'month' then (bk.b_start + interval '1 month' - interval '1 day')::date
        else end_date
      end as b_end,
      coalesce(sum(ev.e_gross), 0) as t_gross,
      coalesce(sum(ev.e_refund), 0) as t_refund,
      coalesce(sum(ev.e_cash), 0) as t_cash,
      coalesce(sum(ev.e_card), 0) as t_card,
      coalesce(sum(ev.e_mm), 0) as t_mm,
      coalesce(sum(ev.e_cogs), 0) as t_cogs,
      coalesce(sum(ev.e_over), 0) as t_over
    from buckets bk
    left join events ev
      on case period
        when 'day' then ev.e_date
        when 'week' then date_trunc('week', ev.e_date::timestamp)::date
        when 'month' then date_trunc('month', ev.e_date::timestamp)::date
        else start_date
      end = bk.b_start
    group by bk.b_start
  )
  select
    t.b_start,
    t.b_end,
    t.t_gross,
    t.t_refund,
    t.t_gross - t.t_refund,
    t.t_cash,
    t.t_card,
    t.t_mm,
    t.t_cogs,
    t.t_gross - t.t_refund - t.t_cogs,
    case when t.t_gross - t.t_refund <= 0 then 0::numeric
      else round((t.t_gross - t.t_refund - t.t_cogs) * 100 / (t.t_gross - t.t_refund), 1) end,
    t.t_over
  from totals t
  order by t.b_start;
end;
$$;

revoke all on function public.admin_profit_report(text, date, date) from public, anon;
grant execute on function public.admin_profit_report(text, date, date) to authenticated;

create function public.admin_profit_report_items(start_date date, end_date date)
returns table (
  item_id uuid,
  item_name text,
  item_unit text,
  item_active boolean,
  quantity_sold numeric,
  revenue numeric,
  cogs numeric,
  gross_profit numeric,
  margin_percent numeric,
  oversold_units numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can read the profit report' using errcode = '42501';
  end if;

  if start_date is null or end_date is null then
    raise exception 'start_date and end_date are required' using errcode = '22023';
  end if;

  if end_date < start_date then
    raise exception 'end_date must not be before start_date' using errcode = '22023';
  end if;

  if start_date < date '2000-01-01' or end_date > date '2100-12-31' then
    raise exception 'dates must be between 2000-01-01 and 2100-12-31' using errcode = '22023';
  end if;

  if end_date - start_date + 1 > 1000 then
    raise exception 'the range must not be longer than 1000 days' using errcode = '22023';
  end if;

  return query
  with sale_events as (
    select
      sl.item_id as e_item,
      sl.quantity as e_qty,
      sl.quantity * sl.charged_unit_price as e_rev,
      coalesce((select sum(a.quantity * a.unit_cost)
        from public.sale_line_allocations a where a.sale_line_id = sl.id), 0) as e_cogs,
      coalesce((select sum(f.quantity)
        from public.sale_line_shortfalls f where f.sale_line_id = sl.id), 0) as e_over
    from public.sales s
    join public.sale_lines sl on sl.sale_id = s.id
    where s.device_time >= start_date::timestamp at time zone 'UTC'
      and s.device_time < (end_date + 1)::timestamp at time zone 'UTC'
  ),
  refund_events as (
    select
      sl.item_id as e_item,
      -r.quantity as e_qty,
      -(r.quantity * sl.charged_unit_price) as e_rev,
      -coalesce((select sum(ra.quantity * a.unit_cost)
        from public.refund_allocations ra
        join public.sale_line_allocations a on a.id = ra.sale_line_allocation_id
        where ra.refund_id = r.id), 0) as e_cogs,
      -coalesce((select sum(ra.quantity)
        from public.refund_allocations ra
        where ra.refund_id = r.id and ra.sale_line_allocation_id is null), 0) as e_over
    from public.refunds r
    join public.sale_lines sl on sl.id = r.sale_line_id
    where r.device_time >= start_date::timestamp at time zone 'UTC'
      and r.device_time < (end_date + 1)::timestamp at time zone 'UTC'
  ),
  per_item as (
    select
      ev.e_item as p_item,
      sum(ev.e_qty) as p_qty,
      sum(ev.e_rev) as p_rev,
      sum(ev.e_cogs) as p_cogs,
      sum(ev.e_over) as p_over
    from (
      select * from sale_events
      union all
      select * from refund_events
    ) ev
    group by ev.e_item
  )
  select
    i.id,
    i.name,
    i.unit,
    i.active,
    p.p_qty,
    p.p_rev,
    p.p_cogs,
    p.p_rev - p.p_cogs,
    case when p.p_rev <= 0 then 0::numeric
      else round((p.p_rev - p.p_cogs) * 100 / p.p_rev, 1) end,
    p.p_over
  from per_item p
  join public.items i on i.id = p.p_item
  order by i.name, i.id;
end;
$$;

revoke all on function public.admin_profit_report_items(date, date) from public, anon;
grant execute on function public.admin_profit_report_items(date, date) to authenticated;
