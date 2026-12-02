-- Local development seed (#21, #127): six fake accounts, stock data and cashier activity.
-- Runs on `supabase db reset`. Safe to run again: every insert is
-- `on conflict do nothing`; only the six profile roles are re-applied. Sales, refunds and
-- shifts go through the real triggers; allocations, shortfalls, flags and stock changes are
-- never inserted here.
-- Passwords here are fake and local only.
begin;

do $$
begin
  -- The published local JWT secret is the marker of the local Supabase stack.
  if current_setting('app.settings.jwt_secret', true)
     is distinct from 'super-secret-jwt-token-with-at-least-32-characters-long' then
    raise exception 'seed.sql refuses to run: this is not the local Supabase stack';
  end if;
end
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new,
  email_change_token_current, reauthentication_token, phone_change,
  phone_change_token
)
select
  '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated',
  u.email, extensions.crypt(u.password, extensions.gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', '', '', '', '', ''
from (values
  ('5eed0000-0000-4000-8000-000000000001'::uuid, 'admin@fifostockpos.test', 'Dev-Admin-Pass-01'),
  ('5eed0000-0000-4000-8000-000000000002'::uuid, 'buyer@fifostockpos.test', 'Dev-Buyer-Pass-01'),
  ('5eed0000-0000-4000-8000-000000000003'::uuid, 'cashier@fifostockpos.test', 'Dev-Cashier-Pass-01'),
  ('5eed0000-0000-4000-8000-000000000004'::uuid, 'inactive@fifostockpos.test', 'Dev-Inactive-Pass-01'),
  ('5eed0000-0000-4000-8000-000000000005'::uuid, 'cashier2@fifostockpos.test', 'Dev-Cashier2-Pass-01'),
  ('5eed0000-0000-4000-8000-000000000006'::uuid, 'buyer2@fifostockpos.test', 'Dev-Buyer2-Pass-01')
) as u (id, email, password)
on conflict do nothing;

insert into auth.identities (
  id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
)
select
  gen_random_uuid(), u.id::text, u.id,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email', now(), now(), now()
from auth.users u
where u.id::text like '5eed0000-%'
on conflict do nothing;

-- The on_auth_user_created trigger made the profiles with a null role.
update public.profiles p
set role = v.role::public.app_role, active = v.active, display_name = v.display_name
from (values
  ('5eed0000-0000-4000-8000-000000000001'::uuid, 'admin', true, 'Admin Efua'),
  ('5eed0000-0000-4000-8000-000000000002'::uuid, 'buyer', true, 'Buyer Kofi'),
  ('5eed0000-0000-4000-8000-000000000003'::uuid, 'cashier', true, 'Cashier Abena'),
  ('5eed0000-0000-4000-8000-000000000004'::uuid, 'cashier', false, 'Cashier Yaa'),
  ('5eed0000-0000-4000-8000-000000000005'::uuid, 'cashier', true, 'Cashier Esi'),
  ('5eed0000-0000-4000-8000-000000000006'::uuid, 'buyer', true, 'Buyer Yaw')
) as v (id, role, active, display_name)
where p.id = v.id;

insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active)
values
  ('5eed1000-0000-4000-8000-000000000001', 'Rice 50kg', null, 'bag', 10, 40, true),
  ('5eed1000-0000-4000-8000-000000000002', 'Tomato Paste 400g', '6009876543210', 'tin', 24, 120, true)
on conflict do nothing;

-- Created by buyer 1, with the values a Buyer's insert policy allows.
insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active, created_by)
values
  ('5eed1000-0000-4000-8000-000000000003', 'Sugar 1kg', null, 'pack', 0, 0, true,
   '5eed0000-0000-4000-8000-000000000002')
on conflict do nothing;

insert into public.purchase_submissions (
  id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, status, rejection_reason
)
values
  ('5eed2000-0000-4000-8000-000000000001', 'melchior', '5eed1000-0000-4000-8000-000000000001',
   20, 45000, '5eed0000-0000-4000-8000-000000000002', now() - interval '8 days', 'approved', null),
  ('5eed2000-0000-4000-8000-000000000002', 'melchior', '5eed1000-0000-4000-8000-000000000001',
   20, 48000, '5eed0000-0000-4000-8000-000000000002', now() - interval '2 days', 'approved', null),
  ('5eed2000-0000-4000-8000-000000000003', 'melchior', '5eed1000-0000-4000-8000-000000000002',
   48, 650, '5eed0000-0000-4000-8000-000000000002', now(), 'pending', null),
  ('5eed2000-0000-4000-8000-000000000004', 'melchior', '5eed1000-0000-4000-8000-000000000003',
   30, 800, '5eed0000-0000-4000-8000-000000000006', now() - interval '1 hour', 'pending', null)
on conflict do nothing;

insert into public.inventory_batches (
  id, item_id, source_submission_id, cost_price, selling_price,
  quantity_purchased, quantity_remaining, status, approved_at
)
values
  ('5eed3000-0000-4000-8000-000000000001', '5eed1000-0000-4000-8000-000000000001',
   '5eed2000-0000-4000-8000-000000000001', 45000, 52000, 20, 20, 'active', now() - interval '7 days'),
  ('5eed3000-0000-4000-8000-000000000002', '5eed1000-0000-4000-8000-000000000001',
   '5eed2000-0000-4000-8000-000000000002', 48000, 56000, 20, 20, 'queued', now() - interval '1 day')
on conflict do nothing;

-- Activity. Everything below runs as postgres with no JWT claims, so the cashier ids given
-- here are kept. Each sale below is on a shift of
-- the same cashier that was open at its device_time (enforced since #107). Insert order is the allocation order.
insert into public.shifts (id, cashier_id, opened_at, opening_float)
values
  ('5eed4000-0000-4000-8000-000000000001', '5eed0000-0000-4000-8000-000000000003', now() - interval '4 hours', 50000),
  ('5eed4000-0000-4000-8000-000000000002', '5eed0000-0000-4000-8000-000000000005', now() - interval '9 hours', 50000),
  ('5eed4000-0000-4000-8000-000000000003', '5eed0000-0000-4000-8000-000000000004', now() - interval '5 days', 30000)
on conflict do nothing;

-- 1: the inactive cashier
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000001', '5eed0000-0000-4000-8000-000000000004',
        '5eed4000-0000-4000-8000-000000000003', now() - interval '4 days 20 hours', 'cash', null)
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000001', '5eed5000-0000-4000-8000-000000000001',
        '5eed1000-0000-4000-8000-000000000001', 2, 52000)
on conflict do nothing;

-- 2 to 4: cashier 2 (the Tomato Paste line is an oversell: that item has no batch)
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000002', '5eed0000-0000-4000-8000-000000000005',
        '5eed4000-0000-4000-8000-000000000002', now() - interval '8 hours', 'cash', null)
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000002', '5eed5000-0000-4000-8000-000000000002',
        '5eed1000-0000-4000-8000-000000000001', 6, 52000)
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000003', '5eed5000-0000-4000-8000-000000000002',
        '5eed1000-0000-4000-8000-000000000002', 2, 900)
on conflict do nothing;
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000003', '5eed0000-0000-4000-8000-000000000005',
        '5eed4000-0000-4000-8000-000000000002', now() - interval '7 hours', 'card', null)
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000004', '5eed5000-0000-4000-8000-000000000003',
        '5eed1000-0000-4000-8000-000000000001', 4, 52000)
on conflict do nothing;
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000004', '5eed0000-0000-4000-8000-000000000005',
        '5eed4000-0000-4000-8000-000000000002', now() - interval '6 hours', 'mobile_money', 'MOMO-5EED-0001')
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000005', '5eed5000-0000-4000-8000-000000000004',
        '5eed1000-0000-4000-8000-000000000001', 3, 52000)
on conflict do nothing;

-- 5: cashier 2 closes the shift (the claim is local to this transaction and cleared at once)
do $$
begin
  if exists (select 1 from public.shifts
             where id = '5eed4000-0000-4000-8000-000000000002' and closed_at is null) then
    perform set_config('request.jwt.claims',
      '{"sub":"5eed0000-0000-4000-8000-000000000005","role":"authenticated"}', true);
    perform public.close_shift('5eed4000-0000-4000-8000-000000000002', 311000);
    perform set_config('request.jwt.claims', '', true);
  end if;
end
$$;

-- 6: a late refund from the till, synced after the close
insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
values ('5eed7000-0000-4000-8000-000000000001', '5eed6000-0000-4000-8000-000000000002', 1,
        'Customer returned one bag, torn sack', 'cash', '5eed0000-0000-4000-8000-000000000005',
        now() - interval '5 hours 30 minutes')
on conflict do nothing;

-- 7: the admin recalculates the closed shift
do $$
begin
  if exists (select 1 from public.shifts
             where id = '5eed4000-0000-4000-8000-000000000002'
               and closed_at is not null and recalculated_at is null) then
    perform set_config('request.jwt.claims',
      '{"sub":"5eed0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
    perform public.recalculate_shift('5eed4000-0000-4000-8000-000000000002');
    perform set_config('request.jwt.claims', '', true);
  end if;
end
$$;

-- 8 to 10: cashier 1 (sale 5005 spans both Rice batches and is charged below batch 2's price)
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000005', '5eed0000-0000-4000-8000-000000000003',
        '5eed4000-0000-4000-8000-000000000001', now() - interval '3 hours', 'cash', null)
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000006', '5eed5000-0000-4000-8000-000000000005',
        '5eed1000-0000-4000-8000-000000000001', 8, 52000)
on conflict do nothing;
insert into public.sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference)
values ('5eed5000-0000-4000-8000-000000000006', '5eed0000-0000-4000-8000-000000000003',
        '5eed4000-0000-4000-8000-000000000001', now() - interval '2 hours', 'card', 'CARD-5EED-0001')
on conflict do nothing;
insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
values ('5eed6000-0000-4000-8000-000000000007', '5eed5000-0000-4000-8000-000000000006',
        '5eed1000-0000-4000-8000-000000000001', 1, 56000)
on conflict do nothing;
insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
values ('5eed7000-0000-4000-8000-000000000002', '5eed6000-0000-4000-8000-000000000006', 2,
        'Two bags damaged on delivery', 'cash', '5eed0000-0000-4000-8000-000000000003',
        now() - interval '1 hour')
on conflict do nothing;

commit;
