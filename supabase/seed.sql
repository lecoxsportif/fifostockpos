-- Local development seed (#21): four fake accounts and a little stock data.
-- Runs on `supabase db reset`. Safe to run again: every insert is
-- `on conflict do nothing`; only the four profile roles are re-applied.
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
  ('5eed0000-0000-4000-8000-000000000004'::uuid, 'inactive@fifostockpos.test', 'Dev-Inactive-Pass-01')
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
set role = v.role::public.app_role, active = v.active
from (values
  ('5eed0000-0000-4000-8000-000000000001'::uuid, 'admin', true),
  ('5eed0000-0000-4000-8000-000000000002'::uuid, 'buyer', true),
  ('5eed0000-0000-4000-8000-000000000003'::uuid, 'cashier', true),
  ('5eed0000-0000-4000-8000-000000000004'::uuid, 'cashier', false)
) as v (id, role, active)
where p.id = v.id;

insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active)
values
  ('5eed1000-0000-4000-8000-000000000001', 'Rice 50kg', null, 'bag', 10, 40, true),
  ('5eed1000-0000-4000-8000-000000000002', 'Tomato Paste 400g', '6009876543210', 'tin', 24, 120, true)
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
   48, 650, '5eed0000-0000-4000-8000-000000000002', now(), 'pending', null)
on conflict do nothing;

insert into public.inventory_batches (
  id, item_id, source_submission_id, cost_price, selling_price,
  quantity_purchased, quantity_remaining, status, approved_at
)
values
  ('5eed3000-0000-4000-8000-000000000001', '5eed1000-0000-4000-8000-000000000001',
   '5eed2000-0000-4000-8000-000000000001', 45000, 52000, 20, 12, 'active', now() - interval '7 days'),
  ('5eed3000-0000-4000-8000-000000000002', '5eed1000-0000-4000-8000-000000000001',
   '5eed2000-0000-4000-8000-000000000002', 48000, 56000, 20, 20, 'queued', now() - interval '1 day')
on conflict do nothing;

commit;
