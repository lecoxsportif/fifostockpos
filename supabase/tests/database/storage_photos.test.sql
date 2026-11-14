begin;
select plan(67);

-- Storage rules for purchase photos (#19). Size, MIME type, signed URLs and the public URL are
-- enforced by the Storage service, not Postgres: scripts/storage-e2e.mjs tests them.
-- The security matrix covers only the public schema, so this file inventories storage.objects.

-- Fixtures (as the postgres superuser). Profiles are created by the trigger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'inactive-admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'other-buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000b3', 'inactive-buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com'),
  ('00000000-0000-0000-0000-0000000000d1', 'norole@example.com');
update public.profiles set role = 'admin' where id::text ~ '-0000000000a[12]$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b[123]$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';
update public.profiles set active = false where id::text ~ '-0000000000(a2|b3)$';
insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket');
insert into storage.objects (bucket_id, name) values
  ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/seed.jpg'),
  ('purchase-photos', '00000000-0000-0000-0000-0000000000b2/seed.jpg');

-- Helpers: run as the caller (security invoker), so row level security applies. They return the
-- number of rows touched (try_delete also returns 0 when the delete raises).
create function pg_temp.try_update() returns bigint language plpgsql as $f$
declare c bigint;
begin
  update storage.objects set metadata = '{}'::jsonb where bucket_id = 'purchase-photos';
  get diagnostics c = row_count;
  return c;
end $f$;
create function pg_temp.try_delete() returns bigint language plpgsql as $f$
declare c bigint;
begin
  delete from storage.objects where bucket_id = 'purchase-photos';
  get diagnostics c = row_count;
  return c;
exception when others then
  -- Storage also blocks direct deletes with a trigger (storage.protect_delete): nothing is deleted.
  return 0;
end $f$;
grant execute on function pg_temp.try_update(), pg_temp.try_delete() to public;

-- Bucket (section A)
select is(
  (select row(public, file_size_limit, allowed_mime_types) from storage.buckets where id = 'purchase-photos'),
  row(false, 5242880::bigint, array['image/jpeg', 'image/png', 'image/webp']),
  'purchase-photos is private, 5 MiB, JPEG/PNG/WebP'
);
select is((select name from storage.buckets where id = 'purchase-photos'), 'purchase-photos', 'bucket name equals its id');

-- Policy inventory (section F)
select is(
  (select array_agg(policyname || ':' || cmd || ':' || roles::text order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects'),
  array['purchase_photos_insert_buyer:INSERT:{authenticated}', 'purchase_photos_select_admin:SELECT:{authenticated}'],
  'storage.objects has exactly the two purchase photo policies, both for authenticated'
);
select is((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd in ('UPDATE', 'DELETE', 'ALL')), 0::bigint, 'no UPDATE, DELETE or ALL policy on storage.objects');
select is((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and (roles::text like '%anon%' or roles::text like '%public%')), 0::bigint, 'no policy for anon or public on storage.objects');
select is((select count(*) from storage.buckets where public), 0::bigint, 'no bucket is public');
select is((select relrowsecurity from pg_class where oid = 'storage.objects'::regclass), true, 'row level security is enabled on storage.objects');

-- Active buyer (sections B and C)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/ok.jpg')$$, 'buyer uploads own folder file .jpg');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/ok.jpeg')$$, 'buyer uploads own folder file .jpeg');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/ok.png')$$, 'buyer uploads own folder file .png');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/ok.webp')$$, 'buyer uploads own folder file .webp');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/A_b-9.jpg')$$, 'name with letters, digits, underscore and hyphen is accepted');
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg')$$, '100-character name is accepted');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b2/a.jpg')$$, '42501', null, 'buyer upload rejected: another buyer id as folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', 'a.jpg')$$, '42501', null, 'buyer upload rejected: no folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000B1/a.jpg')$$, '42501', null, 'buyer upload rejected: uppercase own id');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/x/a.jpg')$$, '42501', null, 'buyer upload rejected: extra folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/')$$, '42501', null, 'buyer upload rejected: empty file name');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a.gif')$$, '42501', null, 'buyer upload rejected: a.gif');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a')$$, '42501', null, 'buyer upload rejected: no extension');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a.JPG')$$, '42501', null, 'buyer upload rejected: uppercase extension');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a b.jpg')$$, '42501', null, 'buyer upload rejected: space in name');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a.b.jpg')$$, '42501', null, 'buyer upload rejected: extra dot');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/a..jpg')$$, '42501', null, 'buyer upload rejected: double dot');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/..')$$, '42501', null, 'buyer upload rejected: dot dot');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg')$$, '42501', null, 'buyer upload rejected: 101-character name');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/.jpg')$$, '42501', null, 'buyer upload rejected: empty base name');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '/00000000-0000-0000-0000-0000000000b1/a.jpg')$$, '42501', null, 'buyer upload rejected: leading slash');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1//a.jpg')$$, '42501', null, 'buyer upload rejected: empty folder level');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('other-bucket', '00000000-0000-0000-0000-0000000000b1/a.jpg')$$, '42501', null, 'buyer upload to another bucket is rejected');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/ok.jpg') on conflict (bucket_id, name collate "C") where not is_versioned do update set metadata = '{}'::jsonb$$, '42501', null, 'buyer upsert over an existing path is denied');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'buyer sees no objects, own or other');
select is((select pg_temp.try_update()), 0::bigint, 'buyer update affects 0 rows');
select is((select pg_temp.try_delete()), 0::bigint, 'buyer delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos' and name = '00000000-0000-0000-0000-0000000000b1/ok.jpg'), 1::bigint, 'the buyer file survives the update and delete attempts');
-- Active admin (section D)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos' and name = '00000000-0000-0000-0000-0000000000b1/seed.jpg'), 1::bigint, 'admin sees a buyer object');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos' and name like '00000000-0000-0000-0000-0000000000b2/%'), 1::bigint, 'admin sees another buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'other-bucket'), 0::bigint, 'admin sees nothing in another bucket');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000a1/a.jpg')$$, '42501', null, 'admin cannot upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/admin.jpg')$$, '42501', null, 'admin cannot upload to a buyer folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/seed.jpg') on conflict (bucket_id, name collate "C") where not is_versioned do update set metadata = '{}'::jsonb$$, '42501', null, 'admin upsert over an existing path is denied');
select is((select pg_temp.try_update()), 0::bigint, 'admin update affects 0 rows');
select is((select pg_temp.try_delete()), 0::bigint, 'admin delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos' and name like '00000000-0000-0000-0000-0000000000b1/%'), 7::bigint, 'all of the first buyer files survive the admin attempts');
-- Everyone else (section E)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b2/a.jpg')$$, 'other buyer can upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/z.jpg')$$, '42501', null, 'other buyer cannot upload to the first buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'other buyer sees no objects');
select is((select pg_temp.try_delete()), 0::bigint, 'other buyer delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b3","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b3/a.jpg')$$, '42501', null, 'inactive buyer cannot upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/z.jpg')$$, '42501', null, 'inactive buyer cannot upload to the first buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'inactive buyer sees no objects');
select is((select pg_temp.try_delete()), 0::bigint, 'inactive buyer delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000a2/a.jpg')$$, '42501', null, 'inactive admin cannot upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/z.jpg')$$, '42501', null, 'inactive admin cannot upload to the first buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'inactive admin sees no objects');
select is((select pg_temp.try_delete()), 0::bigint, 'inactive admin delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000c1/a.jpg')$$, '42501', null, 'cashier cannot upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/z.jpg')$$, '42501', null, 'cashier cannot upload to the first buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'cashier sees no objects');
select is((select pg_temp.try_delete()), 0::bigint, 'cashier delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000d1/a.jpg')$$, '42501', null, 'user with no role cannot upload to own folder');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/z.jpg')$$, '42501', null, 'user with no role cannot upload to the first buyer folder');
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos'), 0::bigint, 'user with no role sees no objects');
select is((select pg_temp.try_delete()), 0::bigint, 'user with no role delete affects 0 rows');
reset role;
select set_config('request.jwt.claims', '', true);
-- Anonymous
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok($$insert into storage.objects (bucket_id, name) values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/anon.jpg')$$, '42501', null, 'anon cannot upload');
select is((select count(*) from storage.objects), 0::bigint, 'anon sees no objects');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*) from storage.objects where bucket_id = 'purchase-photos' and name like '00000000-0000-0000-0000-0000000000b1/%'), 7::bigint, 'all of the first buyer files still exist at the end');
select * from finish();
rollback;
