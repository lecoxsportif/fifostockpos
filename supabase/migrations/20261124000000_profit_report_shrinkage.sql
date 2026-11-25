-- Stock adjustments (shrinkage) in the profit reports (issue #60).
-- admin_profit_report and admin_profit_report_items gain six numeric columns at the end:
-- shrinkage_damaged, shrinkage_missing, shrinkage_found, shrinkage_other, shrinkage and
-- profit_after_shrinkage. The return type changes, so both functions are dropped and
-- recreated (same arguments, language, volatility, security, search_path and grants).
--
-- Owner decisions (comment on #60): all four categories count, netted (found offsets losses),
-- each also shown separately; the loss is a separate line, so gross_profit and margin_percent
-- keep their #18 meaning.
--   loss        = -(quantity_change x the adjusted batch's CURRENT cost_price), so a removal is
--                 a positive loss and found stock a negative one
--   shrinkage_<category> = sum of loss of that category dated in the bucket
--   shrinkage   = the four columns added up (negative when more was found than lost)
--   profit_after_shrinkage = gross_profit - shrinkage
-- An adjustment is dated by the Ghana (UTC) date of its created_at (Ghana is UTC+0 with no
-- daylight saving, so the result never depends on the session time zone); the filter is a
-- range bound on the timestamptz column. The items function also lists an item that has only
-- adjustments in the range. Sales, refunds, COGS, revenue and margin are not touched by
-- adjustments. Nothing else changes: no table, view or earlier migration.
--
-- Index: the reports filter the append-only stock_adjustments by created_at range, like
-- sales_device_time_idx and refunds_device_time_idx (#18), and the table only grows, so
-- stock_adjustments_created_at_idx is added.

create index stock_adjustments_created_at_idx on public.stock_adjustments (created_at);

drop function public.admin_profit_report(text, date, date);
drop function public.admin_profit_report_items(date, date);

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
  oversold_units numeric,
  shrinkage_damaged numeric,
  shrinkage_missing numeric,
  shrinkage_found numeric,
  shrinkage_other numeric,
  shrinkage numeric,
  profit_after_shrinkage numeric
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
  -- Stock adjustments (#60). loss = -(quantity_change x the batch's current cost_price):
  -- a removal is a positive loss, found stock a negative one. An adjustment is dated by the
  -- Ghana (UTC) date of its created_at, which has no device_time.
  adj_events as (
    select
      (a.created_at at time zone 'UTC')::date as a_date,
      a.category as a_cat,
      -(a.quantity_change * b.cost_price) as a_loss
    from public.stock_adjustments a
    join public.inventory_batches b on b.id = a.batch_id
    where a.created_at >= start_date::timestamp at time zone 'UTC'
      and a.created_at < (end_date + 1)::timestamp at time zone 'UTC'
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
  ),
  adj_totals as (
    select
      bk.b_start,
      coalesce(sum(ad.a_loss) filter (where ad.a_cat = 'damaged'), 0) as s_damaged,
      coalesce(sum(ad.a_loss) filter (where ad.a_cat = 'missing'), 0) as s_missing,
      coalesce(sum(ad.a_loss) filter (where ad.a_cat = 'found'), 0) as s_found,
      coalesce(sum(ad.a_loss) filter (where ad.a_cat = 'other'), 0) as s_other
    from buckets bk
    left join adj_events ad
      on case period
        when 'day' then ad.a_date
        when 'week' then date_trunc('week', ad.a_date::timestamp)::date
        when 'month' then date_trunc('month', ad.a_date::timestamp)::date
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
    t.t_over,
    j.s_damaged,
    j.s_missing,
    j.s_found,
    j.s_other,
    j.s_damaged + j.s_missing + j.s_found + j.s_other,
    t.t_gross - t.t_refund - t.t_cogs - (j.s_damaged + j.s_missing + j.s_found + j.s_other)
  from totals t
  join adj_totals j on j.b_start = t.b_start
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
  oversold_units numeric,
  shrinkage_damaged numeric,
  shrinkage_missing numeric,
  shrinkage_found numeric,
  shrinkage_other numeric,
  shrinkage numeric,
  profit_after_shrinkage numeric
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
  ),
  adj_per_item as (
    select
      b.item_id as j_item,
      coalesce(sum(-(a.quantity_change * b.cost_price)) filter (where a.category = 'damaged'), 0) as j_damaged,
      coalesce(sum(-(a.quantity_change * b.cost_price)) filter (where a.category = 'missing'), 0) as j_missing,
      coalesce(sum(-(a.quantity_change * b.cost_price)) filter (where a.category = 'found'), 0) as j_found,
      coalesce(sum(-(a.quantity_change * b.cost_price)) filter (where a.category = 'other'), 0) as j_other
    from public.stock_adjustments a
    join public.inventory_batches b on b.id = a.batch_id
    where a.created_at >= start_date::timestamp at time zone 'UTC'
      and a.created_at < (end_date + 1)::timestamp at time zone 'UTC'
    group by b.item_id
  ),
  listed as (
    select p.p_item as l_item from per_item p
    union
    select j.j_item from adj_per_item j
  )
  select
    i.id,
    i.name,
    i.unit,
    i.active,
    coalesce(p.p_qty, 0),
    coalesce(p.p_rev, 0),
    coalesce(p.p_cogs, 0),
    coalesce(p.p_rev, 0) - coalesce(p.p_cogs, 0),
    case when coalesce(p.p_rev, 0) <= 0 then 0::numeric
      else round((p.p_rev - p.p_cogs) * 100 / p.p_rev, 1) end,
    coalesce(p.p_over, 0),
    coalesce(j.j_damaged, 0),
    coalesce(j.j_missing, 0),
    coalesce(j.j_found, 0),
    coalesce(j.j_other, 0),
    coalesce(j.j_damaged, 0) + coalesce(j.j_missing, 0) + coalesce(j.j_found, 0) + coalesce(j.j_other, 0),
    coalesce(p.p_rev, 0) - coalesce(p.p_cogs, 0)
      - (coalesce(j.j_damaged, 0) + coalesce(j.j_missing, 0) + coalesce(j.j_found, 0) + coalesce(j.j_other, 0))
  from listed l
  join public.items i on i.id = l.l_item
  left join per_item p on p.p_item = l.l_item
  left join adj_per_item j on j.j_item = l.l_item
  order by i.name, i.id;
end;
$$;

revoke all on function public.admin_profit_report_items(date, date) from public, anon;
grant execute on function public.admin_profit_report_items(date, date) to authenticated;
