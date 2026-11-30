-- #109: record a sale and its lines atomically.
--
-- record_sale(p_sale, p_lines) inserts a sale and all its lines in one transaction and refuses a
-- sale with no lines. It adds no second copy of any rule: the inserts run through the triggers,
-- checks and foreign keys of #11, #12 and #107 unchanged. Direct inserts stay allowed (#16)
-- until #227 closes them.
--
-- p_sale keys: id, shift_id, device_time, payment_method, payment_reference (optional) and
-- optionally cashier_id. p_lines is an array of objects with id, item_id, quantity and
-- charged_unit_price. Keys are column names; values are cast to the column types, so a bad value
-- fails with the SQLSTATE of a direct insert (22P02, 23502, 23503, 23514 ...).
--
-- security definer with an empty search_path: a Cashier has no privilege on allocations, flags
-- or batches (#16). That bypasses the insert policies of sales and sale_lines, so the caller's
-- role is re-checked here: a signed-in caller whose current_app_role() is not 'cashier' is
-- rejected with 42501 before anything is written. A caller with no user (service key, seed) is
-- allowed, as in #11.
--
-- Lines are inserted ordered by item_id, then id. Each line insert locks its item (#12), so two
-- concurrent sales with the same items in opposite order take the locks in one order and cannot
-- deadlock (40P01).
--
-- Re-send: both inserts use `on conflict (id) do nothing`. An existing sale row is left as
-- stored and only the lines that do not exist yet are added and allocated (partial earlier
-- sync); existing lines are left as stored.
create function public.record_sale(p_sale jsonb, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and public.current_app_role() is distinct from 'cashier' then
    raise exception 'only a cashier can record a sale' using errcode = '42501';
  end if;

  if p_sale is null or jsonb_typeof(p_sale) <> 'object' or p_sale->>'id' is null then
    raise exception 'p_sale must be an object with an id' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'a sale needs at least one line' using errcode = '22023';
  end if;

  if (select count(distinct l ->> 'id') from jsonb_array_elements(p_lines) l)
     <> jsonb_array_length(p_lines) then
    raise exception 'duplicate line id' using errcode = '22023';
  end if;

  insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
  values (
    (p_sale ->> 'id')::uuid,
    (p_sale ->> 'cashier_id')::uuid,
    (p_sale ->> 'shift_id')::uuid,
    (p_sale ->> 'device_time')::timestamptz,
    (p_sale ->> 'payment_method')::public.payment_method,
    p_sale ->> 'payment_reference'
  )
  on conflict (id) do nothing;

  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  select (l ->> 'id')::uuid, (p_sale ->> 'id')::uuid, (l ->> 'item_id')::uuid,
         (l ->> 'quantity')::numeric, (l ->> 'charged_unit_price')::numeric
  from jsonb_array_elements(p_lines) l
  order by (l ->> 'item_id')::uuid, (l ->> 'id')::uuid
  on conflict (id) do nothing;
end;
$$;

revoke all on function public.record_sale(jsonb, jsonb) from public, anon;
grant execute on function public.record_sale(jsonb, jsonb) to authenticated;
