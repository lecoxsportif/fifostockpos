-- Push notification when items fall below their reorder threshold (issue #61).
-- An Admin's phone registers an Expo push token (device_tokens). When a stock decrease takes an
-- active item from at-or-above its reorder threshold to strictly below it (the rule of
-- admin_low_stock, #17), the database records ONE message per transaction (push_outbox) and
-- hands it to the Edge Function low-stock-push through pg_net. The push is a nudge: #42, the
-- low-stock list, stays the source of truth.
--
-- Nothing here can fail or block a sale: every trigger function below catches its own errors,
-- and pg_net only queues the HTTP request, which the pg_net worker sends after the transaction
-- commits (a rolled-back sale sends nothing).
--
-- Secrets are never in this file or in the repository. The function URL and the shared secret
-- are read from Supabase Vault (names low_stock_push_url and low_stock_push_secret); until the
-- owner creates them (_docs/push-notifications.md) the message stays in push_outbox, unsent.

create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------
-- One row per device. A token belongs to one phone, so it is unique: when another Admin signs
-- in on the same phone, register_device_token moves the row to them.
create table public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  token text not null,
  platform text not null default 'android',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint device_tokens_token_key unique (token),
  constraint device_tokens_token_format check (token ~ '^Expo(nent)?PushToken\[[^\]]+\]$'),
  constraint device_tokens_platform_android check (platform = 'android')
);
create index device_tokens_user_id_idx on public.device_tokens (user_id);

-- The items that are below their threshold and already announced (or silently recorded). A row
-- is the "disarmed" state: no further push while it exists. It is deleted (re-armed) as soon as
-- the item is at-or-above its threshold again, inactive or has no threshold. pending_txid is set
-- only for a crossing that must be announced when its transaction commits.
create table public.low_stock_state (
  item_id uuid primary key references public.items (id) on delete cascade,
  below_since timestamptz not null default now(),
  pending_txid bigint
);

-- Messages handed to the push service. The text is fixed here, so it can be tested and it
-- carries no cost, price, margin or GHS amount.
create table public.push_outbox (
  id bigint generated always as identity primary key,
  kind text not null,
  title text not null,
  body text not null,
  data jsonb not null default '{}',
  item_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  dispatch_request_id bigint,
  sent_at timestamptz,
  result jsonb
);

alter table public.device_tokens enable row level security;
alter table public.low_stock_state enable row level security;
alter table public.push_outbox enable row level security;
revoke all on table public.device_tokens from public, anon, authenticated;
revoke all on table public.low_stock_state from public, anon, authenticated;
revoke all on table public.push_outbox from public, anon, authenticated;

-- An active Admin may read their own token rows. Every write goes through the two functions
-- below, so no client can store a token for someone else.
grant select on public.device_tokens to authenticated;
create policy device_tokens_select_admin on public.device_tokens
  for select to authenticated
  using ((select current_app_role()) = 'admin' and user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------
-- Registering and removing a device (called by the app)
-- ---------------------------------------------------------------------------------------
create function public.register_device_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'only an active admin can register a device' using errcode = '42501';
  end if;
  -- The same token again changes nothing but the time; a token of another user moves to the
  -- caller (the phone changed hands without a sign-out reaching the server).
  insert into public.device_tokens (user_id, token)
  values ((select auth.uid()), p_token)
  on conflict (token) do update set user_id = excluded.user_id, updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Removes the caller's own row for this token; any signed-in user may call it (an Admin who was
-- just demoted or deactivated can still sign out cleanly). Returns the number of rows removed.
create function public.unregister_device_token(p_token text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  delete from public.device_tokens
  where token = p_token and user_id = (select auth.uid());
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function public.register_device_token(text) from public, anon, authenticated;
revoke all on function public.unregister_device_token(text) from public, anon, authenticated;
grant execute on function public.register_device_token(text) to authenticated;
grant execute on function public.unregister_device_token(text) to authenticated;

-- ---------------------------------------------------------------------------------------
-- Dispatch: queue the HTTP call to the Edge Function (after commit, through pg_net)
-- ---------------------------------------------------------------------------------------
create function public.low_stock_dispatch(p_outbox_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_request bigint;
begin
  -- Nobody to tell: do not call the function at all.
  if not exists (
    select 1 from public.device_tokens t join public.profiles p on p.id = t.user_id
    where p.active and p.role = 'admin'
  ) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'low_stock_push_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'low_stock_push_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  v_request := net.http_post(
    url := v_url,
    body := jsonb_build_object('outbox_id', p_outbox_id),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 5000);
  update public.push_outbox set dispatch_request_id = v_request where id = p_outbox_id;
end;
$$;

-- ---------------------------------------------------------------------------------------
-- The threshold rule (the same as admin_low_stock) and the armed / disarmed state
-- ---------------------------------------------------------------------------------------
-- For each item: below = active and counted stock < reorder_threshold (so threshold 0 is never
-- below, and stock 5 with threshold 5 is not). A below item gets a state row (announced when it
-- is in p_notify_ids, recorded silently otherwise); an item that is not below loses its row.
create function public.low_stock_sync(p_item_ids uuid[], p_notify_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select i.id,
      i.active and coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
        where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0)
        < i.reorder_threshold as below
    from public.items i
    where i.id = any (p_item_ids)
    order by i.id
  loop
    if r.below then
      insert into public.low_stock_state (item_id, pending_txid)
      values (r.id, case when r.id = any (p_notify_ids) then txid_current() end)
      on conflict (item_id) do nothing;
    else
      delete from public.low_stock_state where item_id = r.id;
    end if;
  end loop;
end;
$$;

-- Statement trigger on inventory_batches (transition tables): which items had their counted
-- stock changed, and for which did it go down. A counted batch is approved with stock left.
create function public.low_stock_batches_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_all uuid[];
  v_down uuid[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct x.item_id) into v_all from n x;
    v_down := '{}';
  elsif tg_op = 'DELETE' then
    select array_agg(distinct x.item_id) into v_all from o x;
    v_down := v_all;
  else
    select array_agg(d.item_id), array_agg(d.item_id) filter (where d.delta < 0)
      into v_all, v_down
    from (
      select u.item_id, sum(u.q) as delta from (
        select x.item_id, -case when x.approved_at is not null and x.quantity_remaining > 0
          then x.quantity_remaining else 0 end as q from o x
        union all
        select y.item_id, case when y.approved_at is not null and y.quantity_remaining > 0
          then y.quantity_remaining else 0 end from n y
      ) u group by u.item_id
    ) d;
  end if;
  if v_all is not null then
    perform public.low_stock_sync(v_all, coalesce(v_down, '{}'));
  end if;
  return null;
exception when others then
  raise warning 'low_stock_batches_changed failed: % (%)', sqlerrm, sqlstate;
  return null;
end;
$$;

-- An item whose threshold or active flag changes is re-evaluated silently: a changed setting is
-- not a stock decrease, but the armed state must follow it.
create function public.low_stock_items_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.low_stock_sync(array[new.id], '{}');
  return null;
exception when others then
  raise warning 'low_stock_items_changed failed: % (%)', sqlerrm, sqlstate;
  return null;
end;
$$;

-- Runs once per row announced in a transaction, when that transaction commits (a deferred
-- constraint trigger). The first run claims every pending row of the transaction (setting
-- pending_txid to null) and writes one message; later runs claim nothing. Items that stopped
-- being low in the same transaction have no state row any more and are left out.
create function public.low_stock_flush()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_count integer;
  v_body text;
  v_outbox bigint;
begin
  with claimed as (
    update public.low_stock_state set pending_txid = null
    where pending_txid = txid_current()
    returning item_id
  )
  select array_agg(item_id order by item_id) into v_ids from claimed;
  if v_ids is null then
    return null;
  end if;
  v_count := cardinality(v_ids);

  if v_count = 1 then
    select case when s.total = 0 then i.name || ': out of stock'
        else i.name || ': ' || s.total::bigint::text || ' ' || i.unit
          || ' left (reorder at ' || i.reorder_threshold::bigint::text || ')' end
      into v_body
    from public.items i
    cross join lateral (
      select coalesce(sum(b.quantity_remaining), 0) as total from public.inventory_batches b
      where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0
    ) s
    where i.id = v_ids[1];
  else
    v_body := v_count || ' items are low on stock';
  end if;

  insert into public.push_outbox (kind, title, body, data, item_ids)
  values ('low_stock', 'Low stock', v_body, jsonb_build_object('route', '/admin/stock/alerts'), v_ids)
  returning id into v_outbox;

  -- The sale is already safe: a failing dispatch is a warning, never an error.
  begin
    perform public.low_stock_dispatch(v_outbox);
  exception when others then
    raise warning 'low_stock_dispatch failed: % (%)', sqlerrm, sqlstate;
  end;
  return null;
exception when others then
  raise warning 'low_stock_flush failed: % (%)', sqlerrm, sqlstate;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------
create trigger low_stock_batches_insert
  after insert on public.inventory_batches
  referencing new table as n
  for each statement execute function public.low_stock_batches_changed();
create trigger low_stock_batches_update
  after update on public.inventory_batches
  referencing old table as o new table as n
  for each statement execute function public.low_stock_batches_changed();
create trigger low_stock_batches_delete
  after delete on public.inventory_batches
  referencing old table as o
  for each statement execute function public.low_stock_batches_changed();
create trigger low_stock_items_update
  after update of reorder_threshold, active on public.items
  for each row execute function public.low_stock_items_changed();

-- Deferred to commit: "after commit" for the one message per transaction.
create constraint trigger low_stock_state_flush
  after insert or update on public.low_stock_state
  deferrable initially deferred
  for each row when (new.pending_txid is not null)
  execute function public.low_stock_flush();

-- `enable always`: also fire under session_replication_role = replica, like #128.
alter table public.inventory_batches enable always trigger low_stock_batches_insert;
alter table public.inventory_batches enable always trigger low_stock_batches_update;
alter table public.inventory_batches enable always trigger low_stock_batches_delete;
alter table public.items enable always trigger low_stock_items_update;
alter table public.low_stock_state enable always trigger low_stock_state_flush;

revoke all on function public.low_stock_dispatch(bigint) from public, anon, authenticated, service_role;
revoke all on function public.low_stock_sync(uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.low_stock_batches_changed() from public, anon, authenticated, service_role;
revoke all on function public.low_stock_items_changed() from public, anon, authenticated, service_role;
revoke all on function public.low_stock_flush() from public, anon, authenticated, service_role;

-- Back-fill: items already below their threshold are recorded silently, so the first sale of
-- one of them does not look like a new crossing.
insert into public.low_stock_state (item_id)
select i.id from public.items i
where i.active and coalesce((select sum(b.quantity_remaining) from public.inventory_batches b
  where b.item_id = i.id and b.approved_at is not null and b.quantity_remaining > 0), 0) < i.reorder_threshold;
