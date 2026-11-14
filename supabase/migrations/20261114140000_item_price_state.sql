-- Item price and stock state table (issue #128).
-- public.item_price_state holds, for every item, the same current_price and stock_state the
-- item_prices view (#17) returns, as a real table: Postgres logical replication cannot
-- replicate views, and a Cashier cannot read inventory_batches (cost lives there), so the
-- sync service (PowerSync, #22) reads this table. It holds no cost, batch or exact quantity.
--
-- It is derived data, not a record: it is rebuilt from inventory_batches and items at any
-- time with `select public.item_price_state_refresh(id) from public.items`, so it is not
-- append-only and nobody writes it by hand. The item_prices view is deliberately left as the
-- independent definition (the tests compare the two).
--
-- Rule (mirrors #17). A counted batch has approved_at not null and quantity_remaining > 0
-- (status is not used: it can lag).
--   current_price  selling_price of the counted batch with the smallest (approved_at, id),
--                  null when there is none (a price of 0 stays 0).
--   stock_state    out if the total remaining over counted batches is 0 (even with a
--                  reorder_threshold of 0), else low if below items.reorder_threshold, else ok.
-- Rows exist for inactive items too (the values do not depend on active); #22 filters on
-- items.active.

create table public.item_price_state (
  item_id uuid primary key references public.items (id) on delete cascade,
  current_price numeric,
  stock_state text not null,
  updated_at timestamptz not null default now(),
  constraint item_price_state_stock_state_check check (stock_state in ('ok', 'low', 'out'))
);

-- Nothing but the owner and service_role touches it. RLS on, no policy, no grant to any API
-- role (not even select: Cashiers get prices through item_prices online and through
-- PowerSync offline; powersync_role is created and granted select by #22).
alter table public.item_price_state enable row level security;
revoke all on table public.item_price_state from public, anon, authenticated;

-- LOCK ORDER. The existing writers lock: approve_submission the submission, then the item
-- `for update`, then insert the batch; sale_lines_allocate and refunds_return_stock the item
-- `for no key update`, then the item's batches `for update` in FIFO order; an Admin item edit
-- the item row. The state row is always locked LAST: item, batches, then the state row. No
-- writer takes a state row and then asks for an item or batch lock, so the existing paths
-- cannot deadlock with it. item_price_state_refresh does NOT lock items or inventory_batches
-- itself (that would change the order). RULE FOR LATER CODE: anything that changes
-- inventory_batches outside these paths (adjust_stock #39, the price correction #75, a
-- migration) must lock the item row first, like #12 and #14.
-- A single statement that touches batches of several items may take state locks in different
-- orders in two sessions; accepted, because the app has no such statement (each sale line,
-- refund and approval touches one item).

-- Recomputes one item's row. The single place that knows the rule: the triggers and the
-- back-fill both call it. security definer: it writes a table nobody else can write.
create function public.item_price_state_refresh(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total numeric;
  v_price numeric;
  v_threshold numeric;
  v_state text;
begin
  -- 1. Make sure the row exists (nothing is written when it does, or when the item is gone).
  insert into public.item_price_state (item_id, current_price, stock_state)
  select i.id, null, 'out' from public.items i where i.id = p_item_id
  on conflict (item_id) do nothing;

  -- 2. Lock it. The values are computed only AFTER the lock, in a separate later statement:
  -- in READ COMMITTED that statement gets a fresh snapshot, so it sees what another writer
  -- committed while we waited. A single insert ... on conflict do update would compute its
  -- values before the lock and could write a stale value.
  perform 1 from public.item_price_state s where s.item_id = p_item_id for update;
  if not found then
    return;
  end if;

  -- 3. Compute (fresh snapshot) and write only when something changed.
  select coalesce(sum(b.quantity_remaining), 0) into v_total
  from public.inventory_batches b
  where b.item_id = p_item_id and b.approved_at is not null and b.quantity_remaining > 0;

  select b.selling_price into v_price
  from public.inventory_batches b
  where b.item_id = p_item_id and b.approved_at is not null and b.quantity_remaining > 0
  order by b.approved_at, b.id
  limit 1;

  select i.reorder_threshold into v_threshold from public.items i where i.id = p_item_id;

  v_state := case
    when v_total = 0 then 'out'
    when v_total < v_threshold then 'low'
    else 'ok'
  end;

  update public.item_price_state s
  set current_price = v_price, stock_state = v_state, updated_at = now()
  where s.item_id = p_item_id
    and (s.current_price, s.stock_state) is distinct from (v_price, v_state);
end;
$$;

-- Trigger function for inventory_batches and items. When a batch moves to another item the
-- old and the new item are both recomputed, in item_id order.
create function public.item_price_state_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'items' then
    perform public.item_price_state_refresh(new.id);
  elsif tg_op = 'DELETE' then
    perform public.item_price_state_refresh(old.item_id);
  elsif tg_op = 'UPDATE' and old.item_id is distinct from new.item_id then
    perform public.item_price_state_refresh(least(old.item_id, new.item_id));
    perform public.item_price_state_refresh(greatest(old.item_id, new.item_id));
  else
    perform public.item_price_state_refresh(new.item_id);
  end if;
  return null;
end;
$$;

-- Only the columns the values depend on. status is deliberately left out (it saves a lock in
-- every promotion and demotion of #12 and #14; the intermediate states inside those loops are
-- harmless because the values do not depend on status). active is not in the items list.
create trigger item_price_state_batches_insert
  after insert on public.inventory_batches
  for each row execute function public.item_price_state_sync();
create trigger item_price_state_batches_update
  after update of item_id, selling_price, quantity_remaining, approved_at on public.inventory_batches
  for each row execute function public.item_price_state_sync();
create trigger item_price_state_batches_delete
  after delete on public.inventory_batches
  for each row execute function public.item_price_state_sync();
create trigger item_price_state_items_insert
  after insert on public.items
  for each row execute function public.item_price_state_sync();
create trigger item_price_state_items_update
  after update of reorder_threshold on public.items
  for each row execute function public.item_price_state_sync();

-- `enable always`: also fire under session_replication_role = replica, like #12 and #14.
alter table public.inventory_batches enable always trigger item_price_state_batches_insert;
alter table public.inventory_batches enable always trigger item_price_state_batches_update;
alter table public.inventory_batches enable always trigger item_price_state_batches_delete;
alter table public.items enable always trigger item_price_state_items_insert;
alter table public.items enable always trigger item_price_state_items_update;

revoke all on function public.item_price_state_refresh(uuid) from public, anon, authenticated;
revoke all on function public.item_price_state_sync() from public, anon, authenticated;

-- Back-fill: one row per existing item, active or not, in this same transaction.
select public.item_price_state_refresh(i.id) from public.items i order by i.id;
