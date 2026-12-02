-- The sale allocation trigger uses the shared batch status helper (issue #175).
-- The rule "the active batch is the oldest approved batch with stock" now lives only in
-- public.inventory_batches_set_active (added by #172). sale_lines_allocate calls it
-- instead of its own inline promotion block. Behaviour does not change.
--
-- Only the function body is replaced. The trigger sale_lines_allocate is neither dropped
-- nor recreated, so it stays `after insert ... for each row` and `enable always`.
-- Locking is unchanged: item row first (for no key update), then the item's batches
-- (for update). The helper takes no locks of its own.

create or replace function public.sale_lines_allocate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  needed numeric := new.quantity;
  b record;
  taken numeric;
begin
  perform 1 from public.items i where i.id = new.item_id for no key update;

  -- FIFO: approved_at ascending, then id. A batch with a null approved_at (queued, not
  -- yet approved) is never drawn from.
  for b in
    select ib.id, ib.cost_price, ib.selling_price, ib.quantity_remaining
    from public.inventory_batches ib
    where ib.item_id = new.item_id
      and ib.approved_at is not null
      and ib.quantity_remaining > 0
    order by ib.approved_at, ib.id
    for update
  loop
    exit when needed = 0;
    taken := least(needed, b.quantity_remaining);

    insert into public.sale_line_allocations (
      sale_line_id, batch_id, quantity, unit_cost, unit_price_expected
    ) values (
      new.id, b.id, taken, b.cost_price, b.selling_price
    );

    -- Remaining and status change in one update: the table check requires both.
    if taken = b.quantity_remaining then
      update public.inventory_batches ib
      set quantity_remaining = 0, status = 'depleted'
      where ib.id = b.id;
    else
      update public.inventory_batches ib
      set quantity_remaining = ib.quantity_remaining - taken
      where ib.id = b.id;
    end if;

    needed := needed - taken;
  end loop;

  if needed > 0 then
    insert into public.sale_line_shortfalls (sale_line_id, quantity)
    values (new.id, needed);
  end if;

  -- Depleted batches are updated above, so the one-active-per-item index is free now.
  -- The promotion rule lives in inventory_batches_set_active, not here.
  perform public.inventory_batches_set_active(new.item_id);

  return null;
end;
$$;

comment on function public.sale_lines_allocate() is
  'FIFO allocation of a sale line to batches. The promotion rule (oldest approved batch with stock is active) lives in inventory_batches_set_active.';

revoke all on function public.sale_lines_allocate() from public, anon, authenticated;
