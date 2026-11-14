begin;
select plan(35);

-- The dev seed (#21, supabase/seed.sql). `supabase test db` does not reset, so the seed is
-- present when this file runs; this file does not delete it.

-- auth.users and auth.identities
select is(
  (select count(*)::int from auth.users where id::text like '5eed0000-%'), 4, 'four seed users');
select is(
  (select array_agg(email::text order by email) from auth.users where id::text like '5eed0000-%'),
  array['admin@fifostockpos.test', 'buyer@fifostockpos.test', 'cashier@fifostockpos.test', 'inactive@fifostockpos.test'],
  'the four emails');
select is(
  (select count(*)::int from auth.users where id::text like '5eed0000-%' and email_confirmed_at is not null),
  4, 'all four are confirmed');
select is(
  (select count(*)::int from auth.identities where user_id::text like '5eed0000-%' and provider = 'email'),
  4, 'four email identities');

-- profiles
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000001'), 'admin', 'admin role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000002'), 'buyer', 'buyer role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000003'), 'cashier', 'cashier role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000004'), 'cashier', 'inactive user is a cashier');
select is(
  (select array_agg(active order by id) from public.profiles where id::text like '5eed0000-%'),
  array[true, true, true, false], 'admin, buyer, cashier active; inactive cashier not');

-- password hashes
select ok((select encrypted_password = extensions.crypt('Dev-Admin-Pass-01', encrypted_password) from auth.users where email = 'admin@fifostockpos.test'), 'admin hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Buyer-Pass-01', encrypted_password) from auth.users where email = 'buyer@fifostockpos.test'), 'buyer hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Cashier-Pass-01', encrypted_password) from auth.users where email = 'cashier@fifostockpos.test'), 'cashier hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Inactive-Pass-01', encrypted_password) from auth.users where email = 'inactive@fifostockpos.test'), 'inactive hash verifies');
select ok(
  not exists (select 1 from auth.users where email = 'admin@fifostockpos.test'
    and encrypted_password = extensions.crypt('wrong-password', encrypted_password)),
  'a wrong password does not verify');

-- items
select is((select count(*)::int from public.items where id::text like '5eed1000-%'), 2, 'two items');
select is((select barcode from public.items where name = 'Rice 50kg' and id::text like '5eed%'), null, 'Rice has no barcode');
select isnt((select barcode from public.items where name = 'Tomato Paste 400g' and id::text like '5eed%'), null, 'Tomato Paste has a barcode');

-- batches
select is((select count(*)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'Rice has two batches');
select is((select count(distinct cost_price)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'different cost prices');
select is((select count(distinct selling_price)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'different selling prices');
select is((select count(*)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001' and status = 'active'), 1, 'exactly one active Rice batch');

-- submissions
select is(
  (select count(*)::int from public.purchase_submissions
    where status = 'pending' and id::text like '5eed2000-%'
      and buyer_id = (select id from auth.users where email = 'buyer@fifostockpos.test')),
  1, 'one pending submission from the seed buyer');
select is((select count(*)::int from public.purchase_submissions where id::text like '5eed2000-%'), 3, 'three submissions');

-- views as the seed Admin
select set_config('request.jwt.claims',
  '{"sub":"5eed0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select is((select count(*)::int from public.admin_low_stock), 1, 'low stock has one row');
select results_eq(
  $$ select name, total_stock::int, reorder_threshold::int from public.admin_low_stock $$,
  $$ values ('Tomato Paste 400g'::text, 0, 24) $$, 'low stock is Tomato Paste, stock 0, threshold 24');
select results_eq(
  $$ select name, quantity_needed::int from public.admin_shopping_list order by name $$,
  $$ values ('Rice 50kg'::text, 8), ('Tomato Paste 400g'::text, 120) $$,
  'shopping list: Rice 8, Tomato Paste 120');
select results_eq(
  $$ select name, current_price::int, stock_state from public.item_prices order by name $$,
  $$ values ('Rice 50kg'::text, 52000, 'ok'::text), ('Tomato Paste 400g'::text, null::int, 'out'::text) $$,
  'item_prices: Rice 52000 ok, Tomato Paste null out');
select is((select count(*)::int from public.item_prices), 2, 'two priced items');

-- item_price_state (#128): kept by triggers; read as the owner (no API role may read it)
reset role;
select is((select count(*)::int from public.item_price_state where item_id::text like '5eed1000-%'), 2, 'item_price_state has a row for each of the two seed items');
select results_eq(
  $$ select i.name, s.current_price::int, s.stock_state from public.item_price_state s join public.items i on i.id = s.item_id
     where s.item_id::text like '5eed1000-%' order by i.name $$,
  $$ values ('Rice 50kg'::text, 52000, 'ok'::text), ('Tomato Paste 400g'::text, null::int, 'out'::text) $$,
  'item_price_state: Rice 52000 ok (stock 32, threshold 10), Tomato Paste null out');
select is_empty(
  $$ select s.item_id from public.item_price_state s
     where s.item_id not in (select id from public.items) $$,
  'item_price_state has no orphan row');
select set_config('request.jwt.claims',
  '{"sub":"5eed0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
create temp table seed_view on commit drop as select id, current_price, stock_state from public.item_prices;
reset role;
select is_empty(
  $$ select coalesce(v.id, s.item_id) from seed_view v
     full join (select p.item_id, p.current_price, p.stock_state from public.item_price_state p
       join public.items i on i.id = p.item_id where i.active) s on s.item_id = v.id
     where v.id is null or s.item_id is null
       or v.current_price is distinct from s.current_price or v.stock_state is distinct from s.stock_state $$,
  'on the seeded database item_price_state equals item_prices for every active item');

select is((select count(*)::int from public.inventory_batches), 2, 'only the two seed batches exist');
select is((select count(*)::int from auth.users where email like '%@fifostockpos.test'), 4, 'only the four seed users use the seed domain');
select is((select count(*)::int from public.profiles where role is not null and id::text like '5eed0000-%'), 4, 'all four seed profiles have a role');

select * from finish();
rollback;
