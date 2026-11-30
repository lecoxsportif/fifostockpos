begin;
select plan(43);

-- Shift rules on sales (issue #107): a sale needs a real shift (foreign key, 23503), of the same
-- cashier (42501), open at the sale's device_time (23514, both bounds inclusive), and a re-sent
-- sale id stays a silent no-op. Fixtures as the postgres superuser (the service key); the
-- cashier cases run as a signed-in Cashier with the real grants and policies of #16, where a
-- Cashier has no select on shifts (so the trigger has to be security definer).
--
-- c1 owns open shift 1 (opened 08:00), c2 owns shift 2 (closed 12:00, set directly), c3 owns
-- shift 3 (opened and closed at 08:00), c4 owns shift 4 (closed by close_shift), c5 is a cashier
-- with no shift in play. a1 is an Admin.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'cashier2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'cashier3@example.com'),
  ('00000000-0000-0000-0000-0000000000c4', 'cashier4@example.com'),
  ('00000000-0000-0000-0000-0000000000c5', 'cashier5@example.com');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c[1-5]$';

insert into public.shifts (id, cashier_id, opened_at, opening_float) values
  ('d1070000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', '2026-11-14 08:00:00+00', 0),
  ('d1070000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c2', '2026-11-14 08:00:00+00', 0),
  ('d1070000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000c3', '2026-11-14 08:00:00+00', 0),
  ('d1070000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000c4', '2026-11-14 08:00:00+00', 0);
update public.shifts set closed_at = '2026-11-14 12:00:00+00', counted_cash = 0, expected_cash = 0,
  cash_variance = 0, card_total = 0, mobile_money_total = 0
where id = 'd1070000-0000-0000-0000-000000000002';
update public.shifts set closed_at = '2026-11-14 08:00:00+00', counted_cash = 0, expected_cash = 0,
  cash_variance = 0, card_total = 0, mobile_money_total = 0
where id = 'd1070000-0000-0000-0000-000000000003';

-- Foreign key
select is((select count(*)::int from pg_constraint where conrelid = 'public.sales'::regclass and contype = 'f'
    and confrelid = 'public.shifts'::regclass and confdeltype = 'r'
    and conkey = array[(select attnum from pg_attribute where attrelid = 'public.sales'::regclass and attname = 'shift_id')]),
  1, 'sales.shift_id has a foreign key to shifts, on delete restrict');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-0000000000ff', '2026-11-14 09:00:00+00', 'cash')$$,
  '23503', null, 'service key: a shift_id that is not in shifts fails 23503');
select is((select count(*)::int from public.sales where id = 'a1070000-0000-0000-0000-000000000001'), 0, 'no row was created for the unknown shift');

-- Same cashier, as signed-in cashiers (real grants)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
select throws_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000002', 'd1070000-0000-0000-0000-0000000000ff', '2026-11-14 09:00:00+00', 'cash')$$,
  '23503', null, 'signed-in cashier: an unknown shift fails 23503');
select lives_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000003', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 09:00:00+00', 'cash')$$,
  'signed-in cashier: a sale on their own open shift succeeds');
select throws_ok($$select id from public.shifts$$, '42501', null, 'precondition: a Cashier has no select on shifts, so the trigger must be security definer');
select throws_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000004', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 09:00:00+00', 'cash')$$,
  '42501', null, 'cashier c1 inserting a sale on cashier c2''s shift fails 42501');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 09:00:00+00', 'cash')$$,
  '42501', null, 'naming the shift owner as cashier_id does not help: the caller overwrites it, 42501');
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select throws_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000006', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 09:00:00+00', 'cash')$$,
  '42501', null, 'an Admin (the caller becomes the cashier) on a cashier''s shift fails 42501');
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.sales where id in ('a1070000-0000-0000-0000-000000000004', 'a1070000-0000-0000-0000-000000000005', 'a1070000-0000-0000-0000-000000000006')), 0, 'the rejected sales created no row');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 09:00:00+00', 'cash')$$,
  '42501', null, 'service key: cashier_id c2 on c1''s shift fails 42501 (the check uses the final cashier_id)');
select is((select count(*)::int from public.sales where id = 'a1070000-0000-0000-0000-000000000007'), 0, 'the service-key rejected sale created no row');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 09:00:00+00', 'cash')$$,
  'service key: the shift owner as cashier_id succeeds');

-- Open shift (shift 1, opened 08:00, still open)
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 08:00:00+00', 'cash')$$,
  'open shift: device_time exactly opened_at succeeds');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-000000000001', '2026-11-15 08:00:00+00', 'cash')$$,
  'open shift: device_time a day after opened_at succeeds');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 07:59:59+00', 'cash')$$,
  '23514', null, 'open shift: one second before opened_at fails 23514');

-- Closed shift (shift 2, 08:00 to 12:00)
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 08:00:00+00', 'cash')$$,
  'closed shift: device_time exactly opened_at succeeds');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 12:00:00+00', 'cash')$$,
  'closed shift: device_time exactly closed_at succeeds');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 07:59:59+00', 'cash')$$,
  '23514', null, 'closed shift: one second before opened_at fails 23514');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000023', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 12:00:01+00', 'cash')$$,
  '23514', null, 'closed shift: one second after closed_at fails 23514');
select is((select count(*)::int from public.sales where id in ('a1070000-0000-0000-0000-000000000012', 'a1070000-0000-0000-0000-000000000022', 'a1070000-0000-0000-0000-000000000023')), 0, 'the out-of-window sales created no row');

-- Shift opened and closed in the same instant (shift 3, 08:00)
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000030', '00000000-0000-0000-0000-0000000000c3', 'd1070000-0000-0000-0000-000000000003', '2026-11-14 08:00:00+00', 'cash')$$,
  'zero-length shift: the exact instant succeeds');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-0000000000c3', 'd1070000-0000-0000-0000-000000000003', '2026-11-14 07:59:59+00', 'cash')$$,
  '23514', null, 'zero-length shift: one second before fails 23514');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000032', '00000000-0000-0000-0000-0000000000c3', 'd1070000-0000-0000-0000-000000000003', '2026-11-14 08:00:01+00', 'cash')$$,
  '23514', null, 'zero-length shift: one second after fails 23514');

-- Offline sale that syncs after close_shift ran (shift 4, closed for real by its cashier)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c4","role":"authenticated"}', true);
select lives_ok($$select * from public.close_shift('d1070000-0000-0000-0000-000000000004', 0)$$, 'c4 closes shift 4 with close_shift');
select lives_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000040', 'd1070000-0000-0000-0000-000000000004', '2026-11-14 09:00:00+00', 'cash')$$,
  'offline path: a sale made inside the shift and synced after the close succeeds (signed-in cashier)');
select throws_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000041', 'd1070000-0000-0000-0000-000000000004', '2026-11-14 07:59:59+00', 'cash')$$,
  '23514', null, 'a sale synced after the close but made before the shift opened fails 23514');
reset role;
select set_config('request.jwt.claims', '', true);
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000042', '00000000-0000-0000-0000-0000000000c4', 'd1070000-0000-0000-0000-000000000004', (select closed_at + interval '1 second' from public.shifts where id = 'd1070000-0000-0000-0000-000000000004'), 'cash')$$,
  '23514', null, 'a sale one second after the real closed_at fails 23514');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000043', '00000000-0000-0000-0000-0000000000c4', 'd1070000-0000-0000-0000-000000000004', (select closed_at from public.shifts where id = 'd1070000-0000-0000-0000-000000000004'), 'cash')$$,
  'a sale at exactly the real closed_at succeeds');

-- Idempotency: sale 20 is on closed shift 2 (c2); keep a hash of the stored row
create temp table before_row on commit drop as
  select md5(to_jsonb(s)::text) as h from public.sales s where s.id = 'a1070000-0000-0000-0000-000000000020';
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 08:00:00+00', 'cash') on conflict (id) do nothing$$,
  're-sending a sale with identical content raises no error');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2027-01-01 00:00:00+00', 'card') on conflict (id) do nothing$$,
  're-sending a sale whose device_time is now outside the closed shift raises no error');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-0000000000ff', '2026-11-14 08:00:00+00', 'cash') on conflict (id) do nothing$$,
  're-sending a sale whose shift_id is not in shifts raises no error');
select lives_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c1', 'd1070000-0000-0000-0000-000000000001', '2026-11-14 08:00:00+00', 'cash') on conflict (id) do nothing$$,
  're-sending a sale with another cashier''s shift raises no error (service key)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c5","role":"authenticated"}', true);
select lives_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 08:00:00+00', 'cash') on conflict (id) do nothing$$,
  'another signed-in cashier re-sending the sale id raises no error');
select lives_ok($$insert into public.sales (id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', 'd1070000-0000-0000-0000-0000000000ff', '2030-01-01 00:00:00+00', 'cash') on conflict (id) do nothing$$,
  'a signed-in cashier re-sending an existing id with an unknown shift raises no error');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.sales where id = 'a1070000-0000-0000-0000-000000000020'), 1, 'still one row for that sale id');
select is((select md5(to_jsonb(s)::text) from public.sales s where s.id = 'a1070000-0000-0000-0000-000000000020'), (select h from before_row), 'the stored sale is unchanged by every re-send');
select throws_ok($$insert into public.sales (id, cashier_id, shift_id, device_time, payment_method) values ('a1070000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-0000000000c2', 'd1070000-0000-0000-0000-000000000002', '2026-11-14 08:00:00+00', 'cash')$$,
  '23505', null, 'inserting the same sale id without on conflict still fails 23505');

-- Enforcement: a before insert row trigger, security definer, locked-down execute
select is((select count(*)::int from pg_trigger where tgrelid = 'public.sales'::regclass and tgname = 'sales_shift_rules'
    and not tgisinternal and (tgtype & 1) = 1 and (tgtype & 2) = 2 and (tgtype & 4) = 4),
  1, 'sales_shift_rules is a row-level before insert trigger on sales');
select ok('sales_before_insert' < 'sales_shift_rules' collate "C", 'sales_shift_rules sorts after sales_before_insert, so it fires after cashier_id is overwritten');
select is((select prosecdef from pg_proc where oid = 'public.sales_shift_rules()'::regprocedure), true, 'the trigger function is security definer');
select is((select proconfig from pg_proc where oid = 'public.sales_shift_rules()'::regprocedure), array['search_path=""'], 'the trigger function has an empty search_path');
select is((select count(*)::int from unnest(array['public', 'anon', 'authenticated']) r
    where has_function_privilege(case r when 'public' then 0::oid else r::regrole::oid end, 'public.sales_shift_rules()'::regprocedure, 'execute')), 0,
  'execute is revoked from public, anon and authenticated');

select * from finish();
rollback;
