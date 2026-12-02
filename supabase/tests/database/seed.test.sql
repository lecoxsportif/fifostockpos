begin;
select plan(52);

-- The dev seed (#21, #127, supabase/seed.sql). `supabase test db` does not reset, so the seed is
-- present when this file runs; this file does not delete it.

-- auth.users and auth.identities
select is(
  (select count(*)::int from auth.users where id::text like '5eed0000-%'), 6, 'six seed users');
select is(
  (select array_agg(email::text order by email collate "C") from auth.users where id::text like '5eed0000-%'),
  array['admin@fifostockpos.test', 'buyer2@fifostockpos.test', 'buyer@fifostockpos.test', 'cashier2@fifostockpos.test', 'cashier@fifostockpos.test', 'inactive@fifostockpos.test'],
  'the six emails');
select is(
  (select count(*)::int from auth.users where id::text like '5eed0000-%' and email_confirmed_at is not null),
  6, 'all six are confirmed');
select is(
  (select count(*)::int from auth.identities where user_id::text like '5eed0000-%' and provider = 'email'),
  6, 'six email identities');

-- profiles
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000001'), 'admin', 'admin role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000002'), 'buyer', 'buyer role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000003'), 'cashier', 'cashier role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000004'), 'cashier', 'inactive user is a cashier');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000005'), 'cashier', 'cashier 2 role');
select is((select role::text from public.profiles where id = '5eed0000-0000-4000-8000-000000000006'), 'buyer', 'buyer 2 role');
select is(
  (select array_agg(active order by id) from public.profiles where id::text like '5eed0000-%'),
  array[true, true, true, false, true, true], 'only the inactive cashier is not active');

select is(
  (select array_agg(display_name order by id) from public.profiles where id::text like '5eed0000-%'),
  array['Admin Efua', 'Buyer Kofi', 'Cashier Abena', 'Cashier Yaa', 'Cashier Esi', 'Buyer Yaw'],
  'every seed user has a name');

-- password hashes
select ok((select encrypted_password = extensions.crypt('Dev-Admin-Pass-01', encrypted_password) from auth.users where email = 'admin@fifostockpos.test'), 'admin hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Buyer-Pass-01', encrypted_password) from auth.users where email = 'buyer@fifostockpos.test'), 'buyer hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Cashier-Pass-01', encrypted_password) from auth.users where email = 'cashier@fifostockpos.test'), 'cashier hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Inactive-Pass-01', encrypted_password) from auth.users where email = 'inactive@fifostockpos.test'), 'inactive hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Cashier2-Pass-01', encrypted_password) from auth.users where email = 'cashier2@fifostockpos.test'), 'cashier 2 hash verifies');
select ok((select encrypted_password = extensions.crypt('Dev-Buyer2-Pass-01', encrypted_password) from auth.users where email = 'buyer2@fifostockpos.test'), 'buyer 2 hash verifies');
select ok(
  not exists (select 1 from auth.users where email = 'admin@fifostockpos.test'
    and encrypted_password = extensions.crypt('wrong-password', encrypted_password)),
  'a wrong password does not verify');

-- items
select is((select count(*)::int from public.items where id::text like '5eed1000-%'), 3, 'three items');
select is((select barcode from public.items where name = 'Rice 50kg' and id::text like '5eed%'), null, 'Rice has no barcode');
select isnt((select barcode from public.items where name = 'Tomato Paste 400g' and id::text like '5eed%'), null, 'Tomato Paste has a barcode');
select is(
  (select created_by from public.items where name = 'Sugar 1kg' and id::text like '5eed%'),
  '5eed0000-0000-4000-8000-000000000002'::uuid, 'Sugar 1kg was created by buyer 1');
select is((select count(*)::int from public.items where id::text like '5eed1000-%' and created_by is null), 2, 'the other two items have no creator');

-- batches (the stock comes from the sales below)
select is((select count(*)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'Rice has two batches');
select is((select count(distinct cost_price)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'different cost prices');
select is((select count(distinct selling_price)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001'), 2, 'different selling prices');
select is((select count(*)::int from public.inventory_batches where item_id = '5eed1000-0000-4000-8000-000000000001' and status = 'active'), 1, 'exactly one active Rice batch');
select results_eq(
  $$ select quantity_remaining::int, status::text from public.inventory_batches where id::text like '5eed3000-%' order by id $$,
  $$ values (0, 'depleted'::text), (19, 'active'::text) $$, 'Rice batch 1 depleted at 0, batch 2 active at 19');

-- submissions
select is(
  (select count(*)::int from public.purchase_submissions
    where status = 'pending' and id::text like '5eed2000-%'
      and buyer_id = (select id from auth.users where email = 'buyer@fifostockpos.test')),
  1, 'one pending submission from the seed buyer');
select is(
  (select count(*)::int from public.purchase_submissions
    where status = 'pending' and id::text like '5eed2000-%'
      and buyer_id = (select id from auth.users where email = 'buyer2@fifostockpos.test')),
  1, 'one pending submission from buyer 2');
select is((select count(*)::int from public.purchase_submissions where id::text like '5eed2000-%'), 4, 'four submissions');

-- sales, shifts, flags (made by the triggers)
select results_eq(
  $$ select right(id::text, 4), right(cashier_id::text, 1) from public.sales where id::text like '5eed5000-%' order by id $$,
  $$ values ('0001'::text, '4'::text), ('0002', '5'), ('0003', '5'), ('0004', '5'), ('0005', '3'), ('0006', '3') $$,
  'the six sales have the right owners');
select results_eq(
  $$ select right(id::text, 4), closed_at is null,
       counted_cash is null and expected_cash is null and cash_variance is null
         and card_total is null and mobile_money_total is null and recalculated_at is null
     from public.shifts
     where id in ('5eed4000-0000-4000-8000-000000000001', '5eed4000-0000-4000-8000-000000000003') order by id $$,
  $$ values ('0001'::text, true, true), ('0003', true, true) $$,
  'shifts 1 and 3 are open with no sensitive values');
select results_eq(
  $$ select closed_at is not null, counted_cash::int, expected_cash::int, cash_variance::int, card_total::int,
       mobile_money_total::int, recalculated_at is not null
     from public.shifts where id = '5eed4000-0000-4000-8000-000000000002' $$,
  $$ values (true, 311000, 311800, -800, 208000, 156000, true) $$,
  'shift 2 is closed and recalculated');
select is((select count(*)::int from public.shifts where closed_at is null and cashier_id = '5eed0000-0000-4000-8000-000000000005'), 0, 'cashier 2 has no open shift');
select is((select count(*)::int from public.shifts where closed_at is null and cashier_id = '5eed0000-0000-4000-8000-000000000003'), 1, 'cashier 1 has one open shift');
select results_eq(
  $$ select type::text, right(reference_id::text, 4), status::text from public.flags
     where reference_id::text like '5eed%' order by type::text, reference_id $$,
  $$ values ('cash_variance'::text, '0002'::text, 'open'::text), ('oversell', '0003', 'open'),
     ('price_variance', '0006', 'open'), ('refund', '0001', 'open'), ('refund', '0002', 'open') $$,
  'the five flags');
select results_eq(
  $$ select right(sale_line_id::text, 4), quantity::int from public.sale_line_shortfalls
     where sale_line_id::text like '5eed%' $$,
  $$ values ('0003'::text, 2) $$, 'one shortfall: line ...6003, quantity 2');
select results_eq(
  $$ select (select count(*) from public.sales where id::text like '5eed%')::int,
            (select count(*) from public.sale_lines where id::text like '5eed%')::int,
            (select count(*) from public.sale_line_allocations where sale_line_id::text like '5eed%')::int,
            (select count(*) from public.sale_line_shortfalls where sale_line_id::text like '5eed%')::int,
            (select count(*) from public.refunds where id::text like '5eed%')::int,
            (select count(*) from public.refund_allocations where refund_id::text like '5eed%')::int,
            (select count(*) from public.shifts where id::text like '5eed%')::int,
            (select count(*) from public.flags where reference_id::text like '5eed%')::int $$,
  $$ values (6, 7, 7, 1, 2, 2, 3, 5) $$, 'row counts of the activity tables');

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
  $$ values ('Rice 50kg'::text, 21), ('Tomato Paste 400g'::text, 120) $$,
  'shopping list: Rice 21, Tomato Paste 120');
select results_eq(
  $$ select name, current_price::int, stock_state from public.item_prices order by name $$,
  $$ values ('Rice 50kg'::text, 56000, 'ok'::text), ('Sugar 1kg'::text, null::int, 'out'::text), ('Tomato Paste 400g'::text, null::int, 'out'::text) $$,
  'item_prices: Rice 56000 ok, Sugar and Tomato Paste null out');
select is((select count(*)::int from public.item_prices), 3, 'three priced items');

-- item_price_state (#128): kept by triggers; read as the owner (no API role may read it)
reset role;
select is((select count(*)::int from public.item_price_state where item_id::text like '5eed1000-%'), 3, 'item_price_state has a row for each of the three seed items');
select results_eq(
  $$ select i.name, s.current_price::int, s.stock_state from public.item_price_state s join public.items i on i.id = s.item_id
     where s.item_id::text like '5eed1000-%' order by i.name $$,
  $$ values ('Rice 50kg'::text, 56000, 'ok'::text), ('Sugar 1kg'::text, null::int, 'out'::text), ('Tomato Paste 400g'::text, null::int, 'out'::text) $$,
  'item_price_state: Rice 56000 ok (stock 19, threshold 10), Sugar and Tomato Paste null out');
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
select is((select count(*)::int from auth.users where email like '%@fifostockpos.test'), 6, 'only the six seed users use the seed domain');
select is((select count(*)::int from public.profiles where role is not null and id::text like '5eed0000-%'), 6, 'all six seed profiles have a role');

select * from finish();
rollback;
