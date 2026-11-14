-- Price and stock views (issue #17).
-- Three views answer "what does this item sell for now", "how many do we have" and "what
-- must we buy". A Cashier or Buyer sees only name, price and a stock state (ok, low, out),
-- never a cost or an exact quantity; only an Admin sees quantities and the buying lists.
--
-- A counted batch is an inventory_batches row with approved_at not null and
-- quantity_remaining > 0: exactly the set the sale allocation (#12) draws from, so the views
-- and the till agree. status is not used (it can lag: a queued batch with no active one is
-- still sold from). A queued batch with approved_at null never counts.
--   total_stock   sum of quantity_remaining over the counted batches, 0 when there are none.
--   current_price selling_price of the counted batch with the smallest (approved_at, id),
--                 null when there is none (a price of 0 stays 0).
--   stock_state   out if total_stock = 0 (even with a reorder_threshold of 0), else low if
--                 total_stock < reorder_threshold, else ok.
-- Only active items appear. The view carries the order by (name, id); consumers must not
-- rely on it.
--
-- Admin and Cashier are both the database role `authenticated`, and a Cashier cannot read
-- inventory_batches, so an invoker view would show every item as out. All three views run
-- with the owner's rights (the default, never security_invoker) with security_barrier and
-- filter on current_app_role() themselves, like my_shifts and admin_shifts (#15).
-- current_app_role() is null for an inactive user, a user with no role and a user with no
-- profile.
--
-- No new index: inventory_batches_fifo_idx (item_id, approved_at, id) already serves the
-- per-item lookup. Pending purchase submissions are not counted as stock on order (#120).

-- Each view has a single FROM item and scalar subqueries rather than a join or a lateral
-- subquery on purpose: Postgres only reports 42501 (no privilege) for insert, update and
-- delete on a view it considers auto-updatable. A joined view fails first with 55000
-- "cannot insert into view", which would hide the grant being select only.

-- For every active user: id, name, barcode, unit, the price now and the stock state.
create view public.item_prices with (security_barrier = true) as
  select i.id, i.name, i.barcode, i.unit,
    (select b.selling_price from public.inventory_batches b
      where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0
      order by b.approved_at, b.id limit 1) as current_price,
    case
      when coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) = 0 then 'out'
      when coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) < i.reorder_threshold then 'low'
      else 'ok'
    end as stock_state
  from public.items i
  where i.active and public.current_app_role() is not null
  order by i.name, i.id;

-- Active items below their reorder threshold (out-of-stock ones included), Admin only.
create view public.admin_low_stock with (security_barrier = true) as
  select i.id, i.name, i.unit,
    coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) as total_stock,
    i.reorder_threshold
  from public.items i
  where i.active and public.current_app_role() = 'admin'
    and coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) < i.reorder_threshold
  order by i.name, i.id;

-- Active items with stock below their target, and how much to buy. Admin only.
create view public.admin_shopping_list with (security_barrier = true) as
  select i.id, i.name, i.unit,
    coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) as total_stock,
    i.target_stock,
    i.target_stock - coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) as quantity_needed
  from public.items i
  where i.active and public.current_app_role() = 'admin'
    and i.target_stock - coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) > 0
  order by i.name, i.id;

revoke all on table public.item_prices from public, anon, authenticated;
revoke all on table public.admin_low_stock from public, anon, authenticated;
revoke all on table public.admin_shopping_list from public, anon, authenticated;
grant select on public.item_prices to authenticated;
grant select on public.admin_low_stock to authenticated;
grant select on public.admin_shopping_list to authenticated;
