begin;
select plan(124);

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com'),
  ('00000000-0000-0000-0000-0000000000e1', 'noprofile@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'admin', active = false where id = '00000000-0000-0000-0000-0000000000a2';
update public.profiles set role = 'buyer' where id = '00000000-0000-0000-0000-0000000000b1';
update public.profiles set role = 'cashier' where id = '00000000-0000-0000-0000-0000000000c1';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000e1';

insert into public.items (id, name, unit, active) values
  ('10000000-0000-0000-0000-000000000001', 'Item happy', 'unit', true),
  ('10000000-0000-0000-0000-000000000002', 'Item makola', 'unit', true),
  ('10000000-0000-0000-0000-000000000003', 'Item has active', 'unit', true),
  ('10000000-0000-0000-0000-000000000004', 'Item only depleted', 'unit', true),
  ('10000000-0000-0000-0000-000000000005', 'Item only queued', 'unit', true),
  ('10000000-0000-0000-0000-000000000006', 'Item two approvals', 'unit', true),
  ('10000000-0000-0000-0000-000000000007', 'Item inactive', 'unit', false),
  ('10000000-0000-0000-0000-000000000008', 'Item prices', 'unit', true),
  ('10000000-0000-0000-0000-000000000009', 'Item bystander', 'unit', true),
  ('10000000-0000-0000-0000-000000000010', 'Item misc', 'unit', true),
  ('10000000-0000-0000-0000-000000000011', 'Item atomic', 'unit', true),
  ('10000000-0000-0000-0000-000000000012', 'Item access', 'unit', true);
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at) values
  ('20000000-0000-0000-0000-000000000001', 'melchior', '10000000-0000-0000-0000-000000000001', 10, 400, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000002', 'makola', '10000000-0000-0000-0000-000000000002', 3, 0, 1000, 'p.jpg', '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000003', 'melchior', '10000000-0000-0000-0000-000000000003', 5, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000004', 'melchior', '10000000-0000-0000-0000-000000000004', 5, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000005', 'melchior', '10000000-0000-0000-0000-000000000005', 5, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000006', 'melchior', '10000000-0000-0000-0000-000000000006', 4, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000007', 'melchior', '10000000-0000-0000-0000-000000000006', 4, 200, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000008', 'melchior', '10000000-0000-0000-0000-000000000007', 3, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000009', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000010', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000011', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000012', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000013', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000014', 'melchior', '10000000-0000-0000-0000-000000000008', 2, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000015', 'melchior', '10000000-0000-0000-0000-000000000009', 6, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000016', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000017', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000018', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000019', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000020', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000021', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000022', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000023', 'melchior', '10000000-0000-0000-0000-000000000011', 5, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000024', 'melchior', '10000000-0000-0000-0000-000000000010', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now()),
  ('20000000-0000-0000-0000-000000000025', 'melchior', '10000000-0000-0000-0000-000000000012', 1, 100, null, null, '00000000-0000-0000-0000-0000000000b1', now());
insert into public.inventory_batches (id, item_id, source_submission_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at) values
  ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', null, 90, 120, 5, 5, 'active', now() - interval '1 day'),
  ('30000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', null, 90, 120, 5, 0, 'depleted', now() - interval '1 day'),
  ('30000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000005', null, 90, 120, 5, 5, 'queued', now() - interval '1 day'),
  ('30000000-0000-0000-0000-000000000009', '10000000-0000-0000-0000-000000000009', null, 90, 120, 5, 5, 'active', now() - interval '1 day'),
  ('30000000-0000-0000-0000-000000000011', '10000000-0000-0000-0000-000000000011', '20000000-0000-0000-0000-000000000023', 90, 120, 5, 5, 'queued', now() - interval '1 day');

-- The tests read the tables as the Admin, so give that role read access inside this transaction only.
grant select on public.inventory_batches, public.purchase_submissions to authenticated;
create policy test_read_batches on public.inventory_batches for select to authenticated using (true);
create policy test_read_submissions on public.purchase_submissions for select to authenticated using (true);

-- Schema and grants
select has_function('public', 'approve_submission', array['uuid', 'numeric'], 'approve_submission(uuid, numeric) exists');
select has_function('public', 'reject_submission', array['uuid', 'text'], 'reject_submission(uuid, text) exists');
select function_returns('public', 'approve_submission', array['uuid', 'numeric'], 'uuid', 'approve_submission returns uuid');
select function_returns('public', 'reject_submission', array['uuid', 'text'], 'void', 'reject_submission returns nothing');
select is_definer('public', 'approve_submission', array['uuid', 'numeric'], 'approve_submission is security definer');
select is((select proconfig from pg_proc where oid = 'public.approve_submission(uuid, numeric)'::regprocedure), array['search_path=""'], 'approve_submission sets search_path to empty');
select is(has_function_privilege('anon', 'public.approve_submission(uuid, numeric)', 'execute'), false, 'anon cannot execute approve_submission');
select is(has_function_privilege('authenticated', 'public.approve_submission(uuid, numeric)', 'execute'), true, 'authenticated can execute approve_submission');
select is((select count(*)::int from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.approve_submission(uuid, numeric)'::regprocedure and x.grantee = 0), 0, 'public cannot execute approve_submission');
select is_definer('public', 'reject_submission', array['uuid', 'text'], 'reject_submission is security definer');
select is((select proconfig from pg_proc where oid = 'public.reject_submission(uuid, text)'::regprocedure), array['search_path=""'], 'reject_submission sets search_path to empty');
select is(has_function_privilege('anon', 'public.reject_submission(uuid, text)', 'execute'), false, 'anon cannot execute reject_submission');
select is(has_function_privilege('authenticated', 'public.reject_submission(uuid, text)', 'execute'), true, 'authenticated can execute reject_submission');
select is((select count(*)::int from pg_proc p, aclexplode(p.proacl) x where p.oid = 'public.reject_submission(uuid, text)'::regprocedure and x.grantee = 0), 0, 'public cannot execute reject_submission');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
-- Approve: happy path (item 1, quantity 10, unit_cost 400, selling price 550)
create temp table snap1 as select * from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000001';
create temp table res1 (batch_id uuid);
insert into res1 select public.approve_submission('20000000-0000-0000-0000-000000000001', 550);
select is((select count(*)::int from res1 where batch_id is not null), 1, 'approve_submission returns a batch id');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 1, 'exactly one batch is added');
select is((select id from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), (select batch_id from res1), 'the returned id is the new batch');
select is((select item_id from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), '10000000-0000-0000-0000-000000000001'::uuid, 'batch item_id is correct');
select is((select cost_price::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 400, 'batch cost_price is correct');
select is((select selling_price::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 550, 'batch selling_price is correct');
select is((select quantity_purchased::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 10, 'batch quantity_purchased is correct');
select is((select quantity_remaining::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 10, 'batch quantity_remaining is correct');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 'active'::public.batch_status, 'batch status is correct');
select ok((select abs(extract(epoch from approved_at - clock_timestamp())) < 5 from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000001'), 'approved_at is set to the time of the call');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000001'), 'approved'::public.submission_status, 'the submission becomes approved');
select is((select rejection_reason from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000001'), null, 'rejection_reason stays null');
select is((select to_jsonb(s) - 'status' from public.purchase_submissions s where id = '20000000-0000-0000-0000-000000000001'), (select to_jsonb(s) - 'status' from snap1 s), 'no other submission column changes');
select is((select (b.item_id = s.item_id and s.status = 'approved') from public.inventory_batches b join public.purchase_submissions s on s.id = b.source_submission_id where s.id = '20000000-0000-0000-0000-000000000001'), true, 'the batch item matches the submission and its source is approved');
-- Makola
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000002', 550)$$, 'makola submission approves');
select is((select cost_price::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000002'), 333, 'makola total_paid 1000, quantity 3 gives cost_price 333');
-- Batch status
select is((select status from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000002'), 'active'::public.batch_status, 'an item with no active or queued batch gets an active batch');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000003', 550)$$, 'approve for an item with an active batch');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000003'), 'queued'::public.batch_status, 'an item with an active batch gets a queued batch');
select is((select status || quantity_remaining::text from public.inventory_batches where id = '30000000-0000-0000-0000-000000000003'), 'active5', 'the existing active batch is unchanged');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000004', 550)$$, 'approve for an item with only depleted batches');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000004'), 'active'::public.batch_status, 'an item whose other batches are depleted gets an active batch');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000005', 550)$$, 'approve for an item with a queued batch and no active one');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000005'), 'queued'::public.batch_status, 'a new batch does not jump ahead of an older queued batch');
select is((select count(*)::int from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000005' and status = 'active'), 0, 'that item still has no active batch');
-- FIFO order with two approvals for one item
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000006', 550)$$, 'first approval for item 6');
select pg_sleep(0.05);
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000007', 650)$$, 'second approval for item 6');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000007'), 'queued'::public.batch_status, 'the second approval is queued');
select ok((select approved_at is not null from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000007'), 'a queued batch created here has approved_at set');
select ok((select b2.approved_at > b1.approved_at from public.inventory_batches b1, public.inventory_batches b2 where b1.source_submission_id = '20000000-0000-0000-0000-000000000006' and b2.source_submission_id = '20000000-0000-0000-0000-000000000007'), 'the later approval has the later approved_at');
select results_eq($$select cost_price::int, selling_price::int from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000006' order by approved_at asc, id asc$$, $$values (100, 550), (200, 650)$$, 'ordering by approved_at, id returns the batches in approval order with their own prices');
-- Other items and submissions are untouched
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000015'), 'pending'::public.submission_status, 'a submission for another item stays pending');
select is((select count(*)::int from public.inventory_batches where item_id = '10000000-0000-0000-0000-000000000009'), 1, 'batches of other items are untouched');
-- Inactive item
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000008', 550)$$, 'approving a submission for an inactive item succeeds');
select is((select status from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000008'), 'active'::public.batch_status, 'the inactive item gets its batch');
-- Selling price accepted
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000009', 0)$$, 'selling price 0 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000009'), 0::numeric, 'selling price 0 is stored');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000010', 1)$$, 'selling price 1 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000010'), 1::numeric, 'selling price 1 is stored');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000011', 549)$$, 'selling price 549 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000011'), 549::numeric, 'selling price 549 is stored');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000012', 550)$$, 'selling price 550 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000012'), 550::numeric, 'selling price 550 is stored');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000013', 9007199254740991)$$, 'selling price 9007199254740991 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000013'), 9007199254740991::numeric, 'selling price 9007199254740991 is stored');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000014', 100)$$, 'selling price 100 is accepted');
select is((select selling_price from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000014'), 100::numeric, 'selling price 100 is stored');
-- Selling price rejected (submission 16 stays pending)
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', null::numeric)$$, '22023', null, 'selling price null is rejected');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', -1)$$, '22023', null, 'selling price -1 is rejected');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', 12.5)$$, '22023', null, 'selling price 12.5 is rejected');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', 0.5)$$, '22023', null, 'selling price 0.5 is rejected');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', 9007199254740992)$$, '22023', null, 'selling price 9007199254740992 is rejected');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000016', 'NaN'::numeric)$$, '22023', null, 'selling price NaN is rejected');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000016'), 'pending'::public.submission_status, 'rejected prices leave the submission pending');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000016'), 0, 'rejected prices create no batch');
-- Reject
select lives_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000018', 'Photo unreadable')$$, 'reject a pending submission');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000018'), 'rejected'::public.submission_status, 'status becomes rejected');
select is((select rejection_reason from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000018'), 'Photo unreadable', 'rejection_reason is the exact text');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000018'), 0, 'rejecting creates no batch');
select lives_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000024', '  padded  ')$$, 'a reason with spaces is accepted');
select is((select rejection_reason from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000024'), '  padded  ', 'the reason is not trimmed');
-- Reject: invalid reasons (submission 17 stays pending)
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', null::text)$$, '22023', null, 'reason null is rejected');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', '')$$, '22023', null, 'reason empty is rejected');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', '   ')$$, '22023', null, 'reason spaces is rejected');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', E'\t\t')$$, '22023', null, 'reason tabs is rejected');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', E'\n\n')$$, '22023', null, 'reason newlines is rejected');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000017', E' \t\n ')$$, '22023', null, 'reason mixed whitespace is rejected');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000017'), 'pending'::public.submission_status, 'invalid reasons leave the submission pending');
-- Single use
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000019', 550)$$, 'approve before approve again');
create temp table snap19 as select * from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000019';
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000019', 550)$$, '55000', 'submission is already approved', 'approve then approve fails with 55000');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000019', 'Too late')$$, '55000', 'submission is already approved', 'approve then reject fails with 55000');
select is((select to_jsonb(s) from public.purchase_submissions s where id = '20000000-0000-0000-0000-000000000019'), (select to_jsonb(s) from snap19 s), 'the second call leaves the approved submission unchanged');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000019'), 1, 'batch count stays 1');
select lives_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000020', 'No receipt')$$, 'reject before approve');
create temp table snap20 as select * from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000020';
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000020', 550)$$, '55000', 'submission is already rejected', 'reject then approve fails with 55000');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000020', 'Again')$$, '55000', 'submission is already rejected', 'reject then reject fails with 55000');
select is((select to_jsonb(s) from public.purchase_submissions s where id = '20000000-0000-0000-0000-000000000020'), (select to_jsonb(s) from snap20 s), 'the second call leaves the rejected submission unchanged');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000020'), 0, 'batch count stays 0');
-- Unknown and null ids
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, 'P0002', null, 'approve unknown id fails with P0002');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'x')$$, 'P0002', null, 'reject unknown id fails with P0002');
select throws_ok($$select public.approve_submission(null, 550)$$, '22023', null, 'approve null id fails with 22023');
select throws_ok($$select public.reject_submission(null, 'x')$$, '22023', null, 'reject null id fails with 22023');
-- Atomic: a batch for this submission already exists, so the insert fails
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000023', 550)$$, '23505', null, 'approve fails when the batch cannot be created');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000023'), 'pending'::public.submission_status, 'the submission is still pending');
-- Access
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'active buyer cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'active buyer cannot reject');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, '42501', null, 'active buyer gets 42501 not P0002 on approve with an unknown id');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'No')$$, '42501', null, 'active buyer gets 42501 not P0002 on reject with an unknown id');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'active cashier cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'active cashier cannot reject');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, '42501', null, 'active cashier gets 42501 not P0002 on approve with an unknown id');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'No')$$, '42501', null, 'active cashier gets 42501 not P0002 on reject with an unknown id');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'user with a null role cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'user with a null role cannot reject');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, '42501', null, 'user with a null role gets 42501 not P0002 on approve with an unknown id');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'No')$$, '42501', null, 'user with a null role gets 42501 not P0002 on reject with an unknown id');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'user with no profile row cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'user with no profile row cannot reject');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, '42501', null, 'user with no profile row gets 42501 not P0002 on approve with an unknown id');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'No')$$, '42501', null, 'user with no profile row gets 42501 not P0002 on reject with an unknown id');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'inactive Admin cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'inactive Admin cannot reject');
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-0000000000ee', 550)$$, '42501', null, 'inactive Admin gets 42501 not P0002 on approve with an unknown id');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-0000000000ee', 'No')$$, '42501', null, 'inactive Admin gets 42501 not P0002 on reject with an unknown id');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, '42501', null, 'anonymous cannot approve');
select throws_ok($$select public.reject_submission('20000000-0000-0000-0000-000000000025', 'No')$$, '42501', null, 'anonymous cannot reject');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select is((select buyer_id from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000025'), '00000000-0000-0000-0000-0000000000b1'::uuid, 'the refused buyer is the one who submitted this submission');
select is((select status from public.purchase_submissions where id = '20000000-0000-0000-0000-000000000025'), 'pending'::public.submission_status, 'refused callers changed nothing');
select is((select count(*)::int from public.inventory_batches where source_submission_id = '20000000-0000-0000-0000-000000000025'), 0, 'refused callers created no batch');
select lives_ok($$select public.approve_submission('20000000-0000-0000-0000-000000000025', 550)$$, 'the active Admin is allowed to approve');
reset role;

select * from finish();
rollback;
