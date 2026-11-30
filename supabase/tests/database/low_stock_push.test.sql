begin;
select plan(67);

-- Push notification for low stock (issue #61): device_tokens, register_device_token,
-- unregister_device_token and the trigger chain that writes one push_outbox message per
-- transaction when an active item crosses below its reorder threshold. `supabase test db` runs on
-- the seeded database, so this file creates its own users and items (ids ending in 0061) and
-- asserts only on them. The whole file is one transaction, so a "transaction" of the system under
-- test is simulated by pg_temp.commit_(): it runs the deferred constraint trigger, which is what
-- COMMIT does. pg_net only queues the HTTP request (net.http_request_queue); the real call to
-- the Edge Function, and to Expo, is not made here: the fake push service is the queue itself.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'admin2@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a3';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';

create temp table pr (name text primary key, db_role text, claims text);
insert into pr values
  ('owner', 'postgres', ''),
  ('admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}'),
  ('inactive_admin', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}'),
  ('admin2', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}'),
  ('buyer', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}'),
  ('cashier', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}'),
  ('no_role', 'authenticated', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}'),
  ('anon', 'anon', '{"role":"anon"}');

-- Runs one statement as a principal: 'ok:<rows>' or 'ERR:<sqlstate>:<message>'. A failed
-- statement is rolled back to its own savepoint; a successful one stays.
create function pg_temp.run(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text; n bigint;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt;
    get diagnostics n = row_count;
    res := 'ok:' || n;
  exception when others then
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

-- Runs a one-value select as a principal and returns the value as text (or 'ERR:...').
create function pg_temp.call(p text, stmt text) returns text language plpgsql as $f$
declare pc record; res text;
begin
  select * into pc from pg_temp.pr where name = p;
  perform set_config('request.jwt.claims', pc.claims, true);
  execute format('set local role %I', pc.db_role);
  begin
    execute stmt into res;
  exception when others then
    res := 'ERR:' || sqlstate || ':' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

-- The shift every pg_temp.sell sale belongs to (#107).
insert into public.shifts (id, cashier_id, opened_at, opening_float) values ('c0000000-0000-0000-0000-000000000061', '00000000-0000-0000-0000-0000000000c1', '2026-11-01 00:00:00+00', 0);

create function pg_temp.item(n int) returns uuid language sql as $$
  select ('10000000-0000-0061-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bid(n int, k int) returns uuid language sql as $$
  select ('30000000-0000-0061-' || lpad(k::text, 4, '0') || '-' || lpad(n::text, 12, '0'))::uuid $$;
-- Item n with one approved batch holding `rem`.
create function pg_temp.mk(n int, nm text, rem numeric, thr numeric, act boolean default true)
returns void language plpgsql as $$
begin
  insert into public.items (id, name, unit, reorder_threshold, target_stock, active)
  values (pg_temp.item(n), nm, 'tin', thr, 1000, act);
  insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
    quantity_remaining, status, approved_at)
  values (pg_temp.bid(n, 1), pg_temp.item(n), 100, 150, 1000, rem, 'active', '2026-01-01 00:00:00+00');
end $$;
-- A sale of q units of item n (the real allocation trigger lowers the batches).
create function pg_temp.sell(n int, q numeric) returns void language plpgsql as $$
declare s uuid := gen_random_uuid();
begin
  insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
  values (s, '00000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-000000000061',
    '2026-11-14 10:00:00+00', 'cash');
  insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values (gen_random_uuid(), s, pg_temp.item(n), q, 150);
end $$;
-- COMMIT: fires the deferred constraint trigger of every pending announcement, once.
create function pg_temp.commit_() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end $$;
-- The messages about the items of this file, oldest first, as 'body' lines.
create function pg_temp.msgs() returns text language sql as $$
  select coalesce(string_agg(body, ' | ' order by id), '') from public.push_outbox
  where kind = 'low_stock' and exists (select 1 from unnest(item_ids) i where i::text like '10000000-0000-0061-%') $$;
create function pg_temp.nmsg() returns bigint language sql as $$
  select count(*) from public.push_outbox
  where kind = 'low_stock' and exists (select 1 from unnest(item_ids) i where i::text like '10000000-0000-0061-%') $$;
create function pg_temp.nhttp() returns bigint language sql as $$
  select count(*) from net.http_request_queue $$;
create function pg_temp.armed(n int) returns boolean language sql as $$
  select exists (select 1 from public.low_stock_state where item_id = pg_temp.item(n)) $$;

-- ---------------------------------------------------------------------------------------
-- Registering a device
-- ---------------------------------------------------------------------------------------
select is(pg_temp.run('admin', $q$select public.register_device_token('ExponentPushToken[aaaaaaaa]')$q$), 'ok:1',
  'an active Admin registers a token');
select is((select count(*)::int from public.device_tokens where token = 'ExponentPushToken[aaaaaaaa]'
  and user_id = '00000000-0000-0000-0000-0000000000a1'), 1, 'the token is stored against the Admin');
select is(pg_temp.run('admin', $q$select public.register_device_token('ExponentPushToken[aaaaaaaa]')$q$), 'ok:1',
  'registering the same token again works');
select is((select count(*)::int from public.device_tokens where token = 'ExponentPushToken[aaaaaaaa]'), 1,
  'opening the app again does not create a second row');
select is(pg_temp.run('admin', $q$select public.register_device_token('not a token')$q$),
  'ERR:23514:new row for relation "device_tokens" violates check constraint "device_tokens_token_format"',
  'a malformed token is rejected');
select is(pg_temp.run('cashier', $q$select public.register_device_token('ExponentPushToken[cccccccc]')$q$),
  'ERR:42501:only an active admin can register a device', 'a Cashier cannot register a token');
select is(pg_temp.run('buyer', $q$select public.register_device_token('ExponentPushToken[bbbbbbbb]')$q$),
  'ERR:42501:only an active admin can register a device', 'a Buyer cannot register a token');
select is(pg_temp.run('inactive_admin', $q$select public.register_device_token('ExponentPushToken[dddddddd]')$q$),
  'ERR:42501:only an active admin can register a device', 'an inactive Admin cannot register a token');
select is(pg_temp.run('no_role', $q$select public.register_device_token('ExponentPushToken[eeeeeeee]')$q$),
  'ERR:42501:only an active admin can register a device', 'a user with no role cannot register a token');
select is(pg_temp.run('anon', $q$select public.register_device_token('ExponentPushToken[ffffffff]')$q$),
  'ERR:42501:permission denied for function register_device_token', 'anon cannot call the function');
select is((select count(*)::int from public.device_tokens where token ~ '\[(cccccccc|bbbbbbbb|dddddddd|eeeeeeee|ffffffff)\]'), 0,
  'no token was stored for a Cashier, a Buyer, an inactive Admin, no role or anon');

select is(pg_temp.run('cashier', $q$insert into public.device_tokens (user_id, token) values ('00000000-0000-0000-0000-0000000000c1', 'ExponentPushToken[cccccccc]')$q$),
  'ERR:42501:permission denied for table device_tokens', 'the table rejects a direct insert by a Cashier');
select is(pg_temp.run('admin', $q$insert into public.device_tokens (user_id, token) values ('00000000-0000-0000-0000-0000000000a1', 'ExponentPushToken[gggggggg]')$q$),
  'ERR:42501:permission denied for table device_tokens', 'the table rejects a direct insert, even by the Admin');
select is(pg_temp.run('admin', $q$update public.device_tokens set token = 'ExponentPushToken[hhhhhhhh]'$q$),
  'ERR:42501:permission denied for table device_tokens', 'the table rejects an update');
select is(pg_temp.run('admin', $q$delete from public.device_tokens$q$),
  'ERR:42501:permission denied for table device_tokens', 'the table rejects a direct delete');

-- Another Admin signs in on the same phone: the row moves; and reading is own rows only.
select is(pg_temp.run('admin2', $q$select public.register_device_token('ExponentPushToken[aaaaaaaa]')$q$), 'ok:1',
  'a second Admin registering the same phone token works');
select is((select user_id::text from public.device_tokens where token = 'ExponentPushToken[aaaaaaaa]'),
  '00000000-0000-0000-0000-0000000000a3', 'the row moved to the second Admin');
select is(pg_temp.run('admin', $q$select public.register_device_token('ExponentPushToken[iiiiiiii]')$q$), 'ok:1',
  'the first Admin registers another phone');
select is(pg_temp.run('admin', 'select * from public.device_tokens'), 'ok:1', 'an Admin reads only their own token rows');
select is(pg_temp.run('admin2', 'select * from public.device_tokens'), 'ok:1', 'the second Admin reads only their own token row');
select is(pg_temp.run('cashier', 'select * from public.device_tokens'), 'ok:0', 'a Cashier reads no token row');
select is(pg_temp.run('inactive_admin', 'select * from public.device_tokens'), 'ok:0', 'an inactive Admin reads no token row');

-- Removing a device (sign-out).
select is(pg_temp.run('admin', $q$select public.unregister_device_token('ExponentPushToken[aaaaaaaa]')$q$), 'ok:1',
  'the function runs for the first Admin (the row now belongs to the second)');
select is((select count(*)::int from public.device_tokens where token = 'ExponentPushToken[aaaaaaaa]'), 1,
  'one user cannot remove another user''s token row');
select is((select public.unregister_device_token('ExponentPushToken[iiiiiiii]')), 0,
  'with no signed-in user nothing is removed');
select is(pg_temp.call('admin', $q$select public.unregister_device_token('ExponentPushToken[iiiiiiii]')$q$), '1', 'sign-out removes the token row of that device');
select is(pg_temp.call('admin', $q$select public.unregister_device_token('ExponentPushToken[iiiiiiii]')$q$), '0', 'removing it again removes nothing');
select is((select count(*)::int from public.device_tokens where token = 'ExponentPushToken[iiiiiiii]'), 0,
  'the signed-out device has no row');
select is(pg_temp.run('anon', $q$select public.unregister_device_token('ExponentPushToken[aaaaaaaa]')$q$),
  'ERR:42501:permission denied for function unregister_device_token', 'anon cannot call unregister');

-- ---------------------------------------------------------------------------------------
-- The trigger: no secrets yet (Vault empty), then with the secrets
-- ---------------------------------------------------------------------------------------
-- The second Admin holds the only token (an active Admin).
select pg_temp.mk(1, 'Tomato paste', 10, 5);
select pg_temp.sell(1, 5);
select pg_temp.commit_();
select is(pg_temp.nmsg(), 0::bigint, 'stock 5 with threshold 5 sends nothing');
select is(pg_temp.armed(1), false, 'the item is not below its threshold: armed');
select pg_temp.sell(1, 1);
select pg_temp.commit_();
select is(pg_temp.msgs(), 'Tomato paste: 4 tin left (reorder at 5)', 'stock 4 sends one message with the one-item text');
select is((select title from public.push_outbox where kind = 'low_stock' and item_ids = array[pg_temp.item(1)]), 'Low stock', 'the title is Low stock');
select is(pg_temp.nhttp(), 0::bigint, 'without the Vault secrets no HTTP request is queued (the message waits in the outbox)');
select is((select dispatch_request_id from public.push_outbox where item_ids = array[pg_temp.item(1)]), null, 'and it has no request id');

select vault.create_secret('http://127.0.0.1:54321/functions/v1/low-stock-push', 'low_stock_push_url');
select vault.create_secret('test-secret-not-real', 'low_stock_push_secret');

select pg_temp.sell(1, 1);
select pg_temp.commit_();
select is(pg_temp.nmsg(), 1::bigint, 'a further sale while the item stays below sends nothing more');
select is(pg_temp.nhttp(), 0::bigint, 'and queues no request');

-- Re-arm: stock returns to at-or-above the threshold (a new approved batch), then falls again.
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased,
  quantity_remaining, status, approved_at)
values (pg_temp.bid(1, 2), pg_temp.item(1), 100, 150, 100, 10, 'queued', '2026-01-02 00:00:00+00');
select is(pg_temp.armed(1), false, 'a new approved batch that lifts stock to 13 re-arms the item');
select pg_temp.sell(1, 9);
select pg_temp.commit_();
select is(pg_temp.nmsg(), 2::bigint, 'falling below again (13 to 4) sends a new message');
select is((select count(*)::int from net.http_request_queue), 1, 'with the secrets set the message queues one HTTP request');
select is((select url from net.http_request_queue), 'http://127.0.0.1:54321/functions/v1/low-stock-push', 'to the function URL from Vault');
select is((select headers ->> 'Authorization' from net.http_request_queue), 'Bearer test-secret-not-real', 'with the shared secret from Vault');
select is((select convert_from(body, 'utf8')::jsonb from net.http_request_queue),
  jsonb_build_object('outbox_id', (select max(id) from public.push_outbox where item_ids = array[pg_temp.item(1)])),
  'the request body is only the outbox id: the text is read server side');
select isnt((select dispatch_request_id from public.push_outbox where id = (select max(id) from public.push_outbox where item_ids = array[pg_temp.item(1)])), null,
  'the outbox row records the request id');

-- Out of stock reads differently.
select pg_temp.mk(2, 'Sardines', 5, 5);
select pg_temp.sell(2, 5);
select pg_temp.commit_();
select is((select body from public.push_outbox where item_ids = array[pg_temp.item(2)]), 'Sardines: out of stock', 'stock 0 reads "<name>: out of stock"');

-- Threshold 0 and inactive items never push.
select pg_temp.mk(3, 'No threshold', 3, 0);
select pg_temp.sell(3, 3);
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(3)]), 0, 'an item with threshold 0 never sends a push, even out of stock');
select pg_temp.mk(4, 'Retired', 10, 5, false);
update public.inventory_batches set quantity_remaining = 1 where id = pg_temp.bid(4, 1);
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(4)]), 0, 'an inactive item never sends a push');

-- Several items in one transaction: one message.
select pg_temp.mk(5, 'Rice', 10, 5);
select pg_temp.mk(6, 'Oil', 10, 5);
select pg_temp.mk(7, 'Salt', 10, 5);
select pg_temp.sell(5, 8);
select pg_temp.sell(6, 8);
select pg_temp.sell(7, 2);
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids && array[pg_temp.item(5), pg_temp.item(6), pg_temp.item(7)]), 1,
  'one transaction that crosses several items sends one message');
select is((select body from public.push_outbox where item_ids && array[pg_temp.item(5), pg_temp.item(6)]), '2 items are low on stock',
  'summarising the two items that crossed');
select is((select item_ids from public.push_outbox where item_ids && array[pg_temp.item(5)]), array[pg_temp.item(5), pg_temp.item(6)],
  'and naming them (the item above its threshold is left out)');

-- A rolled-back sale sends nothing and leaves the item armed.
select pg_temp.mk(8, 'Flour', 10, 5);
savepoint sp;
select pg_temp.sell(8, 9);
rollback to savepoint sp;
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(8)]), 0, 'a rolled-back sale sends nothing');
select is(pg_temp.armed(8), false, 'and records no state');

-- Changing the threshold follows the state, silently.
select pg_temp.mk(9, 'Beans', 10, 5);
update public.items set reorder_threshold = 20 where id = pg_temp.item(9);
select is(pg_temp.armed(9), true, 'raising the threshold above the stock records the item as below');
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(9)]), 0, 'without a message (it is not a stock decrease)');
update public.items set reorder_threshold = 4 where id = pg_temp.item(9);
select is(pg_temp.armed(9), false, 'lowering it below the stock re-arms the item');
select pg_temp.sell(9, 7);
select pg_temp.commit_();
select is((select body from public.push_outbox where item_ids = array[pg_temp.item(9)]), 'Beans: 3 tin left (reorder at 4)', 'so the next decrease below the new threshold sends');

-- Deactivating an item clears it.
update public.items set active = false where id = pg_temp.item(9);
select is(pg_temp.armed(9), false, 'deactivating an item clears its state');

-- An adjustment by an Admin sends (real adjust_stock).
select pg_temp.mk(10, 'Pepper', 6, 5);
do $$ begin perform pg_temp.run('admin', format($q$select public.adjust_stock(%L, -2, 'damaged', 'dropped')$q$, pg_temp.bid(10, 1))); end $$;
select pg_temp.commit_();
select is((select body from public.push_outbox where item_ids = array[pg_temp.item(10)]), 'Pepper: 4 tin left (reorder at 5)', 'a stock adjustment that crosses the threshold sends');

-- A merge: the retired duplicate sends nothing, the survivor gains stock.
select pg_temp.mk(11, 'Survivor', 10, 5);
select pg_temp.mk(12, 'Duplicate', 10, 5);
do $$ begin perform pg_temp.run('admin', format($q$select public.admin_merge_items(%L, %L)$q$, pg_temp.item(11), pg_temp.item(12))); end $$;
select pg_temp.commit_();
select is((select count(*)::int from public.push_outbox where item_ids && array[pg_temp.item(11), pg_temp.item(12)]), 0, 'a merge sends nothing: the duplicate is retired and the survivor gains stock');
select is((select active from public.items where id = pg_temp.item(12)), false, 'the merge ran: the duplicate is retired');
select is(pg_temp.armed(12), false, 'and the retired duplicate has no state');

-- Inactive Admins receive nothing: with only an inactive Admin's token, no request is queued.
delete from public.device_tokens;
insert into public.device_tokens (user_id, token) values
  ('00000000-0000-0000-0000-0000000000a2', 'ExponentPushToken[inactive0]');
select pg_temp.mk(13, 'Vinegar', 10, 5);
create temp table http_before as select pg_temp.nhttp() as n;
select pg_temp.sell(13, 8);
select pg_temp.commit_();
select is(pg_temp.nhttp() - (select n from http_before), 0::bigint, 'only an inactive Admin holds a token: no request is queued');
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(13)]), 1, 'the message is still recorded');

-- A failing push path never fails the sale.
insert into public.device_tokens (user_id, token) values
  ('00000000-0000-0000-0000-0000000000a3', 'ExponentPushToken[active000]');
create or replace function public.low_stock_dispatch(p_outbox_id bigint) returns void language plpgsql as $$
begin raise exception 'the push service is down'; end $$;
select pg_temp.mk(14, 'Sugar', 10, 5);
select lives_ok($$select pg_temp.sell(14, 8)$$, 'a sale succeeds while the dispatch function fails');
select lives_ok($$select pg_temp.commit_()$$, 'and so does the commit');
select is((select quantity_remaining from public.inventory_batches where id = pg_temp.bid(14, 1)), 2::numeric, 'the stock change stands');
select is((select count(*)::int from public.push_outbox where item_ids = array[pg_temp.item(14)]), 1, 'and the message is recorded');

select * from finish();
rollback;
