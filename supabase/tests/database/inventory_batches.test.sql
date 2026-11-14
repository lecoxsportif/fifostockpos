begin;
select plan(93);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
insert into public.items (id, name, unit) values
  ('10000000-0000-0000-0000-000000000001', 'Tomato Paste 400g', '400g tin'),
  ('10000000-0000-0000-0000-000000000002', 'Sardines', '125g tin'),
  ('10000000-0000-0000-0000-000000000003', 'Rice 5kg', '5kg bag'),
  ('10000000-0000-0000-0000-000000000004', 'Sugar 1kg', '1kg bag'),
  ('10000000-0000-0000-0000-000000000005', 'Milk Powder', '400g tin');
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at) values
  ('20000000-0000-0000-0000-000000000001', 'melchior', '10000000-0000-0000-0000-000000000001', 10, 100, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000002', 'melchior', '10000000-0000-0000-0000-000000000001', 10, 100, '00000000-0000-0000-0000-0000000000b1', now());

-- Schema
select has_table('public', 'inventory_batches', 'inventory_batches table exists');
select has_pk('public', 'inventory_batches', 'inventory_batches has a primary key');
select col_type_is('public', 'inventory_batches', 'id', 'uuid', 'id is a uuid');
select col_has_default('public', 'inventory_batches', 'id', 'id has a default');
select col_is_fk('public', 'inventory_batches', 'item_id', 'item_id references items');
select col_is_fk('public', 'inventory_batches', 'source_submission_id', 'source_submission_id references purchase_submissions');
select col_is_null('public', 'inventory_batches', 'source_submission_id', 'source_submission_id is optional');
select col_is_null('public', 'inventory_batches', 'approved_at', 'approved_at is optional');
select col_not_null('public', 'inventory_batches', 'created_at', 'created_at is required');
select col_has_default('public', 'inventory_batches', 'created_at', 'created_at has a default');
select enum_has_labels('public', 'batch_status', array['queued', 'active', 'depleted'], 'batch_status has exactly queued, active and depleted');
select has_index('public', 'inventory_batches', 'inventory_batches_fifo_idx', array['item_id', 'approved_at', 'id'], 'FIFO index covers item_id, approved_at, id');
select is((select confdeltype::text from pg_constraint where conrelid = 'public.inventory_batches'::regclass and contype = 'f' and confrelid = 'public.items'::regclass), 'r', 'item FK is on delete restrict');
select is((select confdeltype::text from pg_constraint where conrelid = 'public.inventory_batches'::regclass and contype = 'f' and confrelid = 'public.purchase_submissions'::regclass), 'r', 'submission FK is on delete restrict');
-- Not-null and foreign keys
select throws_ok($$insert into public.inventory_batches (id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '23502', null, 'insert without item_id fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 'queued')$$, '23502', null, 'insert without cost_price fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 'queued')$$, '23502', null, 'insert without selling_price fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 'queued')$$, '23502', null, 'insert without quantity_purchased fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, status) values ('30000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 'queued')$$, '23502', null, 'insert without quantity_remaining fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining) values ('30000000-0000-0000-0000-000000000006', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 1)$$, '23502', null, 'insert without status fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000007', '10000000-0000-0000-0000-0000000000ee', 1, 1, 1, 1, 'queued', null)$$, '23503', null, 'an item_id that is not in items is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000008', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-0000000000ee', 1, 1, 1, 1, 'queued')$$, '23503', null, 'a source_submission_id that is not a submission is rejected');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000009', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued', null)$$, 'insert without approved_at and source_submission_id succeeds');
-- Whole numbers and bounds
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000010', '10000000-0000-0000-0000-000000000001', 0, 1, 1, 1, 'queued', null)$$, 'cost_price 0 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000011', '10000000-0000-0000-0000-000000000001', 1250, 1, 1, 1, 'queued', null)$$, 'cost_price 1250 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000012', '10000000-0000-0000-0000-000000000001', 9007199254740991, 1, 1, 1, 'queued', null)$$, 'cost_price 9007199254740991 is accepted');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000013', '10000000-0000-0000-0000-000000000001', -1, 1, 1, 1, 'queued', null)$$, '23514', null, 'cost_price -1 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000014', '10000000-0000-0000-0000-000000000001', 12.5, 1, 1, 1, 'queued', null)$$, '23514', null, 'cost_price 12.5 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000015', '10000000-0000-0000-0000-000000000001', 9007199254740992, 1, 1, 1, 'queued', null)$$, '23514', null, 'cost_price 9007199254740992 is rejected');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000016', '10000000-0000-0000-0000-000000000001', 1, 0, 1, 1, 'queued', null)$$, 'selling_price 0 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000017', '10000000-0000-0000-0000-000000000001', 1, 1250, 1, 1, 'queued', null)$$, 'selling_price 1250 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000018', '10000000-0000-0000-0000-000000000001', 1, 9007199254740991, 1, 1, 'queued', null)$$, 'selling_price 9007199254740991 is accepted');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000019', '10000000-0000-0000-0000-000000000001', 1, -1, 1, 1, 'queued', null)$$, '23514', null, 'selling_price -1 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000020', '10000000-0000-0000-0000-000000000001', 1, 12.5, 1, 1, 'queued', null)$$, '23514', null, 'selling_price 12.5 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000021', '10000000-0000-0000-0000-000000000001', 1, 9007199254740992, 1, 1, 'queued', null)$$, '23514', null, 'selling_price 9007199254740992 is rejected');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000022', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued', null)$$, 'quantity_purchased 1 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000023', '10000000-0000-0000-0000-000000000001', 1, 1, 9007199254740991, 1, 'queued', null)$$, 'quantity_purchased 9007199254740991 is accepted');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000024', '10000000-0000-0000-0000-000000000001', 1, 1, 0, 1, 'queued', null)$$, '23514', null, 'quantity_purchased 0 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000025', '10000000-0000-0000-0000-000000000001', 1, 1, -1, 1, 'queued', null)$$, '23514', null, 'quantity_purchased -1 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000026', '10000000-0000-0000-0000-000000000001', 1, 1, 1.5, 1, 'queued', null)$$, '23514', null, 'quantity_purchased 1.5 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000027', '10000000-0000-0000-0000-000000000001', 1, 1, 9007199254740992, 1, 'queued', null)$$, '23514', null, 'quantity_purchased 9007199254740992 is rejected');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000028', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 0, 'depleted', now())$$, 'quantity_remaining 0 is accepted');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000029', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 5, 'queued', null)$$, 'quantity_remaining 5 is accepted');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000030', '10000000-0000-0000-0000-000000000001', 1, 1, 10, -1, 'queued', null)$$, '23514', null, 'quantity_remaining -1 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000031', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 2.5, 'queued', null)$$, '23514', null, 'quantity_remaining 2.5 is rejected');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000032', '10000000-0000-0000-0000-000000000001', 1, 1, 9007199254740991, 9007199254740992, 'queued', null)$$, '23514', null, 'quantity_remaining 9007199254740992 is rejected');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000033', '10000000-0000-0000-0000-000000000001', 500, 100, 1, 1, 'queued', null)$$, 'a selling price below the cost price is accepted');
-- Quantity and status rules
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000034', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 10, 'queued', null)$$, 'remaining 10 of 10 purchased passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000035', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 11, 'queued', null)$$, '23514', null, 'remaining 11 of 10 purchased fails');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000036', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 10, 'queued', null);
select throws_ok($$update public.inventory_batches set quantity_remaining = 11 where id = '30000000-0000-0000-0000-000000000036'$$, '23514', null, 'updating remaining from 10 to 11 fails');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000037', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 0, 'depleted', now())$$, 'depleted with remaining 0 passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000038', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 1, 'depleted', now())$$, '23514', null, 'depleted with remaining 1 fails');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000039', '10000000-0000-0000-0000-000000000005', 1, 1, 10, 1, 'active', now())$$, 'active with remaining 1 passes');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000040', '10000000-0000-0000-0000-000000000001', 1, 1, 10, 1, 'queued', null)$$, 'queued with remaining 1 passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000041', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 0, 'active', now())$$, '23514', null, 'active with remaining 0 fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000042', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 0, 'queued', null)$$, '23514', null, 'queued with remaining 0 fails');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000043', '10000000-0000-0000-0000-000000000002', 1, 1, 10, 3, 'active', now());
select throws_ok($$update public.inventory_batches set quantity_remaining = 0 where id = '30000000-0000-0000-0000-000000000043'$$, '23514', null, 'active remaining to 0 without depleted fails');
select lives_ok($$update public.inventory_batches set quantity_remaining = 0, status = 'depleted' where id = '30000000-0000-0000-0000-000000000043'$$, 'remaining 0 with depleted together passes');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000044', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued', null)$$, 'queued with null approved_at passes');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000045', '10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued', now())$$, 'queued with approved_at passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000046', '10000000-0000-0000-0000-000000000002', 1, 1, 1, 1, 'active', null)$$, '23514', null, 'active with null approved_at fails');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000047', '10000000-0000-0000-0000-000000000002', 1, 1, 1, 0, 'depleted', null)$$, '23514', null, 'depleted with null approved_at fails');
-- Active batch uniqueness
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000048', '10000000-0000-0000-0000-000000000001', 1, 1, 5, 5, 'active', now())$$, 'first active batch for an item passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000049', '10000000-0000-0000-0000-000000000001', 1, 1, 5, 5, 'active', now())$$, '23505', null, 'second active batch for the same item fails');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000050', '10000000-0000-0000-0000-000000000002', 1, 1, 5, 5, 'active', now())$$, 'another item can have an active batch');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000051', '10000000-0000-0000-0000-000000000001', 1, 1, 5, 5, 'queued', null)$$, 'another queued batch for an active item passes');
select lives_ok($$insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000052', '10000000-0000-0000-0000-000000000001', 1, 1, 5, 0, 'depleted', now())$$, 'another depleted batch for an active item passes');
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values ('30000000-0000-0000-0000-000000000053', '10000000-0000-0000-0000-000000000001', 1, 1, 5, 5, 'queued', now());
select throws_ok($$update public.inventory_batches set status = 'active' where id = '30000000-0000-0000-0000-000000000053'$$, '23505', null, 'activating a queued batch while another is active fails');
select lives_ok($$update public.inventory_batches set status = 'depleted', quantity_remaining = 0 where item_id = '10000000-0000-0000-0000-000000000001' and status = 'active'$$, 'the active batch is set to depleted');
select lives_ok($$update public.inventory_batches set status = 'active' where id = '30000000-0000-0000-0000-000000000053'$$, 'activating the queued batch afterwards passes');
-- FIFO order (item 3 holds exactly these four batches, item 4 one more)
insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  ('90000000-0000-0000-0000-00000000000c', '10000000-0000-0000-0000-000000000003', 1, 1, 5, 5, 'queued', null),
  ('90000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000003', 1, 1, 5, 5, 'queued', '2026-01-02 00:00:00+00'),
  ('90000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000003', 1, 1, 5, 5, 'queued', '2026-01-02 00:00:00+00'),
  ('90000000-0000-0000-0000-00000000000f', '10000000-0000-0000-0000-000000000003', 1, 1, 5, 5, 'queued', '2026-01-01 00:00:00+00'),
  ('90000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000004', 1, 1, 5, 5, 'queued', '2025-12-01 00:00:00+00');
select is((select array_agg(id::text) from (select id::text from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000003' order by approved_at asc nulls last, id asc) o), array['90000000-0000-0000-0000-00000000000f', '90000000-0000-0000-0000-00000000000a', '90000000-0000-0000-0000-00000000000b', '90000000-0000-0000-0000-00000000000c'], 'FIFO: earlier approved_at first, ties by id ascending, null approved_at last, other items excluded');
select is((select id::text from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000003' order by approved_at asc nulls last, id asc limit 1), '90000000-0000-0000-0000-00000000000f', 'the earliest approved_at comes first although its id is the highest of the approved ones');
select is((select id::text from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000003' order by approved_at asc nulls last, id asc offset 3), '90000000-0000-0000-0000-00000000000c', 'the batch with null approved_at comes last');
select is((select id::text from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000003' order by approved_at asc nulls last, id asc offset 1 limit 1), '90000000-0000-0000-0000-00000000000a', 'equal approved_at is ordered by id ascending');
select is((select count(*)::int from (select id::text from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000003' order by approved_at asc nulls last, id asc) o where id::text = '90000000-0000-0000-0000-000000000001'), 0, 'another item''s batch never appears');
-- Submission link
select lives_ok($$insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000054', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, 'a batch for a submission passes');
select throws_ok($$insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000055', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '23505', null, 'a second batch for the same submission fails');
select lives_ok($$insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('30000000-0000-0000-0000-000000000056', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', 1, 1, 1, 1, 'queued')$$, 'a batch for another submission passes');
select ok((select count(*) from public.inventory_batches where source_submission_id is null) > 1, 'any number of batches with null source_submission_id are allowed');
select throws_ok($$delete from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000001'$$, '23503', null, 'a submission with a batch cannot be deleted');
select throws_ok($$delete from public.items where id = '10000000-0000-0000-0000-000000000001'$$, '23503', null, 'an item with a batch cannot be deleted');
-- Access
select is((select count(*)::int from information_schema.role_table_grants where table_schema = 'public' and table_name = 'inventory_batches' and (grantee in ('anon', 'PUBLIC') or (grantee = 'authenticated' and privilege_type <> 'SELECT'))), 0, 'anon holds no privilege and authenticated only select (#16)');
select is((select relrowsecurity from pg_class where oid = 'public.inventory_batches'::regclass), true, 'row-level security is enabled');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select ok((select count(*) from public.inventory_batches) > 0, 'admin can read inventory_batches');
select throws_ok($$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '42501', null, 'admin cannot insert inventory_batches');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select is((select count(*)::int from public.inventory_batches), 0, 'buyer reads 0 rows of inventory_batches (RLS)');
select throws_ok($$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '42501', null, 'buyer cannot insert inventory_batches');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select is((select count(*)::int from public.inventory_batches), 0, 'cashier reads 0 rows of inventory_batches (RLS)');
select throws_ok($$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '42501', null, 'cashier cannot insert inventory_batches');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select * from public.inventory_batches$$, '42501', null, 'anonymous cannot read inventory_batches');
select throws_ok($$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, '42501', null, 'anonymous cannot insert inventory_batches');
reset role;
select lives_ok($$insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status) values ('10000000-0000-0000-0000-000000000001', 1, 1, 1, 1, 'queued')$$, 'the service key can insert');
select ok((select count(*) from public.inventory_batches) > 0, 'the service key can select');

select * from finish();
rollback;
