begin;
select plan(319);

-- Photo integrity checks (issue #20). pgTAP cannot read files, so it feeds literal 64-character
-- hashes to record_purchase_photo_hash; scripts/photo-integrity-e2e.mjs tests the real hashing.
-- Objects are inserted into storage.objects as postgres with an explicit created_at (Storage
-- sets it in production). Every photo of a scenario uses its own number n: path
-- <buyer>/p<n>.jpg, hash lpad(to_hex(n), 64, '0'), submission id c0000000-...-<n>. Photos with
-- the same bytes are made by passing the same hash to different paths.

-- ---------------------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer1@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'buyer2@example.com'),
  ('00000000-0000-0000-0000-0000000000b3', 'inactive-buyer@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'cashier@example.com');
update public.profiles set role = 'admin' where id::text ~ '-0000000000a1$';
update public.profiles set role = 'buyer' where id::text ~ '-0000000000b[123]$';
update public.profiles set role = 'cashier' where id::text ~ '-0000000000c1$';
update public.profiles set active = false where id::text ~ '-0000000000b3$';
insert into public.items (id, name, barcode, unit, reorder_threshold, target_stock, active)
values ('10000000-0000-0000-0000-000000000001', 'Tomato paste', 'BC-1', '400g tin', 5, 10, true);
insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket');

create function pg_temp.sid(n int) returns uuid language sql as
  $$ select ('c0000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.hx(n int) returns text language sql as
  $$ select lpad(to_hex(n), 64, '0') $$;
create function pg_temp.pth(n int, owner text default 'b1') returns text language sql as
  $$ select '00000000-0000-0000-0000-0000000000' || owner || '/p' || n || '.jpg' $$;
create function pg_temp.up(p text, at timestamptz default '2026-11-14 10:00:00+00') returns void
language sql as
  $$ insert into storage.objects (bucket_id, name, created_at) values ('purchase-photos', p, at) $$;
-- The #20 scenarios do not look at the near-duplicate hash: a hashed photo is resolved by
-- marking its phash as skipped (a repeat of the same value changes nothing).
create function pg_temp.hashv(p text, h text) returns void language sql as
  $$ select public.record_purchase_photo_hash(p, h);
     select public.record_purchase_photo_phash(p, null, 'unsupported') $$;
create function pg_temp.hash(p text, n int) returns void language sql as
  $$ select pg_temp.hashv(p, pg_temp.hx(n)) $$;
-- A makola submission with a photo (captured at the upload time unless told otherwise).
create function pg_temp.sub(n int, p text, captured timestamptz default '2026-11-14 10:00:00+00',
  buyer uuid default '00000000-0000-0000-0000-0000000000b1') returns void language sql as
  $$ insert into public.purchase_submissions
       (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
     values (pg_temp.sid(n), 'makola', '10000000-0000-0000-0000-000000000001', 10, 0, 1000, p,
       buyer, captured) $$;
create function pg_temp.nflags(n int) returns int language sql as
  $$ select count(*)::int from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(n) $$;
create function pg_temp.flag(n int) returns jsonb language sql as
  $$ select details from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(n) $$;
create function pg_temp.keys(d jsonb) returns text language sql as
  $$ select string_agg(k, ',' order by k) from jsonb_object_keys(d) k $$;
create function pg_temp.checked(n int) returns boolean language sql as
  $$ select photo_checked_at is not null from public.purchase_submissions where id = pg_temp.sid(n) $$;

-- Runs one statement as a role and returns 'ok' or the SQLSTATE. Rolled back unless keep.
create function pg_temp.as_(p_sub text, p_role text, p_stmt text, p_keep boolean default false)
returns text language plpgsql as $f$
declare res text;
begin
  perform set_config('request.jwt.claims',
    case when p_sub is not null then '{"sub":"' || p_sub || '","role":"authenticated"}'
         else '{"role":"' || p_role || '"}' end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_stmt;
    res := 'ok';
    if not p_keep then
      raise exception 'rollback' using errcode = 'ZZ001';
    end if;
  exception when others then
    if sqlstate <> 'ZZ001' then
      res := sqlstate;
    end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return res;
end $f$;

-- ---------------------------------------------------------------------------------------
-- A. Tables, columns, indexes, triggers
-- ---------------------------------------------------------------------------------------
select columns_are('public', 'purchase_photos',
  array['path', 'uploaded_at', 'sha256', 'hashed_at', 'hash_attempts', 'last_error', 'created_at',
    'phash', 'phash_skipped'],
  'purchase_photos has exactly the nine columns');
select col_is_pk('public', 'purchase_photos', 'path', 'path is the primary key');
select col_not_null('public', 'purchase_photos', 'uploaded_at', 'uploaded_at is not null');
select col_is_null('public', 'purchase_photos', 'sha256', 'sha256 is nullable');
select col_is_null('public', 'purchase_photos', 'hashed_at', 'hashed_at is nullable');
select col_not_null('public', 'purchase_photos', 'hash_attempts', 'hash_attempts is not null');
select col_default_is('public', 'purchase_photos', 'hash_attempts', '0', 'hash_attempts defaults to 0');
select col_is_null('public', 'purchase_photos', 'last_error', 'last_error is nullable');
select col_not_null('public', 'purchase_photos', 'created_at', 'created_at is not null');
select has_column('public', 'purchase_submissions', 'photo_checked_at', 'purchase_submissions.photo_checked_at exists');
select col_is_null('public', 'purchase_submissions', 'photo_checked_at', 'photo_checked_at is nullable (null = not checked)');

select throws_ok($$insert into public.purchase_photos (path, uploaded_at) values ('   ', now())$$,
  '23514', null, 'a blank path fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, sha256, hashed_at)
  values ('chk/upper.jpg', now(), upper(repeat('a', 64)), now())$$,
  '23514', null, 'an uppercase 64-character hash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, sha256, hashed_at)
  values ('chk/short.jpg', now(), repeat('a', 63), now())$$,
  '23514', null, 'a 63-character hash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, sha256, hashed_at)
  values ('chk/long.jpg', now(), repeat('a', 65), now())$$,
  '23514', null, 'a 65-character hash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, sha256, hashed_at)
  values ('chk/g.jpg', now(), repeat('a', 63) || 'g', now())$$,
  '23514', null, 'a 64-character string containing g fails 23514');
select lives_ok($$insert into public.purchase_photos (path, uploaded_at, sha256, hashed_at)
  values ('chk/ok.jpg', now(), repeat('a', 32) || repeat('0', 32), now())$$,
  'a 64-character lowercase hex hash passes');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, sha256)
  values ('chk/nohashedat.jpg', now(), repeat('a', 64))$$,
  '23514', null, 'a hash without hashed_at fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, hashed_at)
  values ('chk/nohash.jpg', now(), now())$$,
  '23514', null, 'hashed_at without a hash fails 23514');

select is((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'purchase_photos_sha256_idx'),
  'CREATE INDEX purchase_photos_sha256_idx ON public.purchase_photos USING btree (sha256) WHERE (sha256 IS NOT NULL)',
  'pg_indexes: non-unique partial index on purchase_photos (sha256)');
select is((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'purchase_submissions_photo_path_idx'),
  'CREATE INDEX purchase_submissions_photo_path_idx ON public.purchase_submissions USING btree (photo_path)',
  'pg_indexes: index on purchase_submissions (photo_path)');
select ok((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'flags_one_photo_suspect_per_submission')
  ~ '^CREATE UNIQUE INDEX .* \(reference_id\) WHERE \(type = ''photo_suspect''',
  'pg_indexes: unique partial index on flags (reference_id) for photo_suspect');

select is(has_column_privilege('authenticated', 'public.purchase_submissions', 'photo_checked_at', 'insert'),
  false, 'authenticated has no insert grant on photo_checked_at');
select is(has_column_privilege('authenticated', 'public.purchase_submissions', 'photo_checked_at', 'update'),
  false, 'authenticated has no update grant on photo_checked_at');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated',
  $$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, photo_checked_at)
    values (gen_random_uuid(), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 1, '00000000-0000-0000-0000-0000000000b1', now(), now())$$),
  '42501', 'a Buyer insert that supplies photo_checked_at fails 42501');

-- The trigger on storage.objects.
select pg_temp.up(pg_temp.pth(1), '2026-11-14 10:00:00+00');
select is((select uploaded_at from public.purchase_photos where path = pg_temp.pth(1)),
  '2026-11-14 10:00:00+00'::timestamptz, 'an upload records uploaded_at = storage.objects.created_at');
select is((select row(sha256, hashed_at, hash_attempts, last_error) from public.purchase_photos where path = pg_temp.pth(1))::text,
  '(,,0,)', 'a new photo row has no hash, no hashed_at, 0 attempts and no error');
insert into storage.objects (bucket_id, name, created_at)
values ('other-bucket', 'x/other.jpg', '2026-11-14 10:00:00+00');
select is((select count(*)::int from public.purchase_photos where path = 'x/other.jpg'), 0,
  'an object in another bucket produces no row');
select lives_ok($$insert into storage.objects (bucket_id, name, created_at)
  values ('purchase-photos', '   ', '2026-11-14 10:00:00+00')$$,
  'an upload still succeeds when the trigger raises (blank name)');
select is((select count(*)::int from storage.objects where bucket_id = 'purchase-photos' and name = '   '), 1,
  'the object of the failed trigger is stored');
select is((select count(*)::int from public.purchase_photos where path = '   '), 0,
  'the failed trigger stored no purchase_photos row');
select is((select tgenabled::text from pg_trigger where tgname = 'purchase_photos_record_upload'), 'O',
  'purchase_photos_record_upload is enabled (O): postgres cannot alter a trigger on storage.objects, see the migration');
select is((select tgenabled::text from pg_trigger where tgname = 'purchase_submissions_check_photo'), 'A',
  'purchase_submissions_check_photo is enable always');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.prosecdef
    and p.proname in ('purchase_photos_record_upload', 'purchase_submissions_check_photo', 'check_purchase_photo',
      'pending_purchase_photos', 'record_purchase_photo_hash', 'record_purchase_photo_failure', 'check_pending_purchase_photos')
    and p.proconfig @> array['search_path=""']),
  array['check_pending_purchase_photos', 'check_purchase_photo', 'pending_purchase_photos',
    'purchase_photos_record_upload', 'purchase_submissions_check_photo', 'record_purchase_photo_failure',
    'record_purchase_photo_hash'],
  'the seven new functions are security definer with search_path = ''''');

-- Closed table.
select is((select relrowsecurity from pg_class where oid = 'public.purchase_photos'::regclass), true,
  'purchase_photos has row level security on');
select is_empty($$ select 1 from pg_policies where tablename = 'purchase_photos' $$, 'purchase_photos has no policy');
select is_empty($$ select r, p from unnest(array['anon', 'authenticated']) r,
  unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
  where has_table_privilege(r, 'public.purchase_photos', p) $$,
  'anon and authenticated hold no privilege on purchase_photos');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated', 'select * from public.purchase_photos'),
  '42501', 'a Buyer cannot read purchase_photos');
select is(pg_temp.as_(null, 'anon', 'select * from public.purchase_photos'), '42501', 'anon cannot read purchase_photos');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'select * from public.purchase_photos'),
  '42501', 'an Admin cannot read purchase_photos');

-- Append-only and hash-immutable (row chk/ok.jpg holds a hash, row p1 has none).
select throws_ok($$delete from public.purchase_photos$$, '23000', 'purchase_photos is append-only', 'delete fails 23000');
select throws_ok($$truncate public.purchase_photos$$, '23000', 'purchase_photos is append-only', 'truncate fails 23000');
select throws_ok($$update public.purchase_photos set path = 'moved.jpg' where path = 'chk/ok.jpg'$$,
  '23000', null, 'changing path fails 23000');
select throws_ok($$update public.purchase_photos set uploaded_at = now() + interval '1 hour' where path = 'chk/ok.jpg'$$,
  '23000', null, 'changing uploaded_at fails 23000');
select throws_ok($$update public.purchase_photos set sha256 = repeat('b', 64) where path = 'chk/ok.jpg'$$,
  '23000', null, 'setting a different sha256 after one is stored fails 23000');
select throws_ok($$update public.purchase_photos set sha256 = null, hashed_at = null where path = 'chk/ok.jpg'$$,
  '23000', null, 'clearing a stored sha256 fails 23000');
select throws_ok($$update public.purchase_photos set hashed_at = now() + interval '1 hour' where path = 'chk/ok.jpg'$$,
  '23000', null, 'changing hashed_at of a stored hash fails 23000');
select is((select sha256 from public.purchase_photos where path = 'chk/ok.jpg'), repeat('a', 32) || repeat('0', 32),
  'the stored hash is unchanged');
select lives_ok($$update public.purchase_photos set hash_attempts = 3, last_error = 'x' where path = 'chk/ok.jpg'$$,
  'hash_attempts and last_error can change');
select lives_ok($$update public.purchase_photos set sha256 = repeat('c', 64), hashed_at = now(),
    phash_skipped = 'unsupported' where path = pg_temp.pth(1)$$, 'sha256 and hashed_at are set once while sha256 is null');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(1)), repeat('c', 64), 'the hash was stored');
-- p1 now holds a hash set by hand; scenario S1 uses a fresh photo.

-- ---------------------------------------------------------------------------------------
-- B. Service-only functions (limits, order, backfill, cap)
-- ---------------------------------------------------------------------------------------
select throws_ok($$select public.pending_purchase_photos(0)$$, '22023', null, 'pending_purchase_photos(0) raises 22023');
select throws_ok($$select public.pending_purchase_photos(101)$$, '22023', null, 'pending_purchase_photos(101) raises 22023');
select throws_ok($$select public.pending_purchase_photos(null)$$, '22023', null, 'pending_purchase_photos(null) raises 22023');
select lives_ok($$select public.pending_purchase_photos(1)$$, 'p_limit 1 is accepted');
select lives_ok($$select public.pending_purchase_photos(100)$$, 'p_limit 100 is accepted');
select pg_temp.up(pg_temp.pth(142), '2026-11-14 08:02:00+00');
select pg_temp.up(pg_temp.pth(141), '2026-11-14 08:00:00+00');
select pg_temp.up(pg_temp.pth(140), '2026-11-14 08:00:00+00');
select is((select count(*)::int from public.pending_purchase_photos(1)), 1, 'p_limit 1 returns one path');
select is((select array_agg(p order by o) from public.pending_purchase_photos(100) with ordinality t(p, o)
    where p ~ '/p14[0-9]\.jpg$'),
  array[pg_temp.pth(140), pg_temp.pth(141), pg_temp.pth(142)],
  'pending paths come oldest upload first, ties by path');
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(1)), 0,
  'a hashed photo is not pending');

-- Backfill: an object whose trigger did not run (replica role skips non-always triggers).
set local session_replication_role = replica;
insert into storage.objects (bucket_id, name, created_at)
values ('purchase-photos', '00000000-0000-0000-0000-0000000000b1/p143.jpg', '2026-11-14 07:00:00+00');
set local session_replication_role = origin;
select is((select count(*)::int from public.purchase_photos where path = pg_temp.pth(143)), 0,
  'an object whose trigger did not run has no row yet');
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(143)), 1,
  'pending_purchase_photos backfills the missing row and lists it');
select is((select uploaded_at from public.purchase_photos where path = pg_temp.pth(143)),
  '2026-11-14 07:00:00+00'::timestamptz, 'the backfilled row has uploaded_at = created_at');
select is((select count(*)::int from public.purchase_photos where path = '   '), 0,
  'the backfill skips an object with a blank name');

-- Attempt cap and last_error.
select throws_ok($$select public.record_purchase_photo_failure('no/such.jpg', 'x')$$, 'P0002', null,
  'record_purchase_photo_failure on an unknown path raises P0002');
select lives_ok($$select public.record_purchase_photo_failure('00000000-0000-0000-0000-0000000000b1/p141.jpg', repeat('x', 600))$$,
  'record_purchase_photo_failure stores a failure');
select is((select row(hash_attempts, length(last_error))::text from public.purchase_photos where path = pg_temp.pth(141)),
  '(1,500)', 'one attempt is counted and the error is cut to 500 characters');
do $$ begin
  for i in 2..9 loop
    perform public.record_purchase_photo_failure('00000000-0000-0000-0000-0000000000b1/p141.jpg', 'again');
  end loop;
end $$;
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(141)), 1,
  'after 9 failures the path is still pending');
select lives_ok($$select public.record_purchase_photo_failure('00000000-0000-0000-0000-0000000000b1/p141.jpg', 'tenth')$$,
  'the tenth failure is recorded');
select is((select hash_attempts from public.purchase_photos where path = pg_temp.pth(141)), 10, 'hash_attempts is 10');
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(141)), 0,
  'after 10 failures the path no longer appears in pending_purchase_photos');

-- record_purchase_photo_hash.
select pg_temp.up(pg_temp.pth(150));
select throws_ok($$select public.record_purchase_photo_hash('no/such.jpg', repeat('a', 64))$$, 'P0002', null,
  'an unknown path raises P0002');
select throws_ok($$select public.record_purchase_photo_hash('00000000-0000-0000-0000-0000000000b1/p150.jpg', null)$$,
  '22023', null, 'a null hash raises 22023');
select throws_ok($$select public.record_purchase_photo_hash('00000000-0000-0000-0000-0000000000b1/p150.jpg', upper(repeat('a', 64)))$$,
  '22023', null, 'an uppercase hash raises 22023');
select throws_ok($$select public.record_purchase_photo_hash('00000000-0000-0000-0000-0000000000b1/p150.jpg', repeat('a', 63))$$,
  '22023', null, 'a 63-character hash raises 22023');
select throws_ok($$select public.record_purchase_photo_hash('00000000-0000-0000-0000-0000000000b1/p150.jpg', repeat('a', 65))$$,
  '22023', null, 'a 65-character hash raises 22023');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(150)), null, 'a malformed hash stores nothing');
select lives_ok($$select pg_temp.hash(pg_temp.pth(150), 150)$$, 'the first call stores the hash');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(150)), pg_temp.hx(150), 'the hash is stored');
select ok((select hashed_at is not null from public.purchase_photos where path = pg_temp.pth(150)), 'hashed_at is set');
create temp table first_hash as select hashed_at from public.purchase_photos where path = pg_temp.pth(150);
select lives_ok($$select pg_temp.hash(pg_temp.pth(150), 150)$$, 'a repeat call with the same hash is accepted');
select is((select hashed_at from public.purchase_photos where path = pg_temp.pth(150)), (select hashed_at from first_hash),
  'a repeat call changes nothing (hashed_at identical)');
select throws_ok($$select pg_temp.hash(pg_temp.pth(150), 151)$$, '23000', null, 'a repeat with a different hash raises 23000');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(150)), pg_temp.hx(150),
  'the stored hash stays after the rejected repeat');

-- ---------------------------------------------------------------------------------------
-- C. Arrival sequences
-- ---------------------------------------------------------------------------------------
-- The photos of section B that were never hashed would make every later check wait: use up
-- their attempts, which resolves them.
do $$
declare p text;
begin
  foreach p in array array[pg_temp.pth(140), pg_temp.pth(142), pg_temp.pth(143)] loop
    for i in 1..10 loop
      perform public.record_purchase_photo_failure(p, 'given up');
    end loop;
  end loop;
end $$;
-- S1: upload, hash, submission.
select pg_temp.up(pg_temp.pth(201));
select pg_temp.hash(pg_temp.pth(201), 201);
select pg_temp.sub(201, pg_temp.pth(201));
select ok(pg_temp.checked(201), 'upload, hash, submission: checked by the submission trigger');
select is(pg_temp.nflags(201), 0, 'upload, hash, submission: a clean photo gets no flag');
-- S2: submission, upload, hash.
select pg_temp.sub(202, pg_temp.pth(202));
select is(pg_temp.checked(202), false, 'submission first: not checked');
select is((select count(*)::int from public.purchase_photos where path = pg_temp.pth(202)), 0, 'submission first: no photo row yet');
select pg_temp.up(pg_temp.pth(202));
select is(pg_temp.checked(202), false, 'submission, upload: still not checked (not hashed)');
select pg_temp.hash(pg_temp.pth(202), 202);
select ok(pg_temp.checked(202), 'submission, upload, hash: checked when the hash is stored');
select is(pg_temp.nflags(202), 0, 'submission, upload, hash: no flag for a clean photo');
-- S3: upload, submission, hash.
select pg_temp.up(pg_temp.pth(203));
select pg_temp.sub(203, pg_temp.pth(203));
select is(pg_temp.checked(203), false, 'upload, submission: not checked before the hash');
select pg_temp.hash(pg_temp.pth(203), 203);
select ok(pg_temp.checked(203), 'upload, submission, hash: checked when the hash is stored');
-- A photo that was never uploaded: unchecked, no flag, checked when it arrives.
select pg_temp.sub(204, pg_temp.pth(204), '1970-01-01 00:00:00+00');
do $$ begin perform public.check_pending_purchase_photos(); end $$;
select is(pg_temp.checked(204), false, 'a path never uploaded stays unchecked after the sweep');
select is(pg_temp.nflags(204), 0, 'a path never uploaded has no flag');
select is((select count(*)::int from public.purchase_photos where path = pg_temp.pth(204)), 0, 'a path never uploaded has no photo row');
select pg_temp.up(pg_temp.pth(204));
select pg_temp.hash(pg_temp.pth(204), 204);
select ok(pg_temp.checked(204), 'the submission is checked once the object arrives and is hashed');
select is(pg_temp.nflags(204), 1, 'and its epoch capture time is flagged');

-- ---------------------------------------------------------------------------------------
-- C. Time gap boundaries (uploaded_at = 2026-11-14 10:00:00+00)
-- ---------------------------------------------------------------------------------------
select pg_temp.up(pg_temp.pth(210)); select pg_temp.hash(pg_temp.pth(210), 210);
select pg_temp.sub(210, pg_temp.pth(210), '2026-11-13 10:00:00+00');
select is(pg_temp.nflags(210), 0, 'captured exactly 24 hours earlier: no flag');
select pg_temp.up(pg_temp.pth(211)); select pg_temp.hash(pg_temp.pth(211), 211);
select pg_temp.sub(211, pg_temp.pth(211), '2026-11-13 09:59:59+00');
select is(pg_temp.nflags(211), 1, 'captured one second over 24 hours earlier: one flag');
select is((pg_temp.flag(211) ->> 'gap_seconds')::int, 86401, 'gap_seconds = 86401');
select is(pg_temp.flag(211) -> 'reasons', '["time_gap"]'::jsonb, 'the reason is time_gap only');
select is(pg_temp.keys(pg_temp.flag(211)), 'captured_at,gap_seconds,reasons,sha256,uploaded_at',
  'a time_gap-only flag has exactly these keys (no earlier_* keys)');
select is(jsonb_typeof(pg_temp.flag(211) -> 'gap_seconds'), 'number', 'gap_seconds is a JSON number');
select is(jsonb_typeof(pg_temp.flag(211) -> 'reasons'), 'array', 'reasons is a JSON array');
select is(pg_temp.flag(211) ->> 'sha256', pg_temp.hx(211), 'details.sha256 is the stored hash');
select is((pg_temp.flag(211) ->> 'uploaded_at')::timestamptz, '2026-11-14 10:00:00+00'::timestamptz, 'details.uploaded_at is the upload time');
select is((pg_temp.flag(211) ->> 'captured_at')::timestamptz, '2026-11-13 09:59:59+00'::timestamptz, 'details.captured_at is the capture time');
select pg_temp.up(pg_temp.pth(212)); select pg_temp.hash(pg_temp.pth(212), 212);
select pg_temp.sub(212, pg_temp.pth(212), '2026-11-14 10:00:00+00');
select is(pg_temp.nflags(212), 0, 'captured at the upload time: no flag');
select pg_temp.up(pg_temp.pth(213)); select pg_temp.hash(pg_temp.pth(213), 213);
select pg_temp.sub(213, pg_temp.pth(213), '2026-11-14 10:05:00+00');
select is(pg_temp.nflags(213), 0, 'captured exactly 5 minutes later: no flag');
select pg_temp.up(pg_temp.pth(214)); select pg_temp.hash(pg_temp.pth(214), 214);
select pg_temp.sub(214, pg_temp.pth(214), '2026-11-14 10:05:01+00');
select is(pg_temp.nflags(214), 1, 'captured one second over 5 minutes later: one flag');
select is((pg_temp.flag(214) ->> 'gap_seconds')::int, -301, 'gap_seconds = -301');
select is(pg_temp.flag(214) -> 'reasons', '["time_gap"]'::jsonb, 'the future capture reason is time_gap');
select pg_temp.up(pg_temp.pth(215)); select pg_temp.hash(pg_temp.pth(215), 215);
select pg_temp.sub(215, pg_temp.pth(215), '1970-01-01 00:00:00+00');
select is(pg_temp.nflags(215), 1, 'captured_at 1970-01-01 (no usable clock): one flag');
select is((pg_temp.flag(215) ->> 'gap_seconds')::bigint, extract(epoch from '2026-11-14 10:00:00+00'::timestamptz)::bigint,
  'the epoch flag has the full gap in gap_seconds');
select is(pg_temp.flag(215) -> 'reasons', '["time_gap"]'::jsonb, 'the epoch reason is time_gap');

-- ---------------------------------------------------------------------------------------
-- C. Duplicate hash
-- ---------------------------------------------------------------------------------------
-- D1: two buyers, then the same buyer again. Hash group 220.
select pg_temp.up(pg_temp.pth(220)); select pg_temp.hashv(pg_temp.pth(220), pg_temp.hx(220));
select pg_temp.sub(220, pg_temp.pth(220));
select is(pg_temp.nflags(220), 0, 'the first submission of some bytes is not flagged');
select pg_temp.up(pg_temp.pth(221, 'b2')); select pg_temp.hashv(pg_temp.pth(221, 'b2'), pg_temp.hx(220));
select pg_temp.sub(221, pg_temp.pth(221, 'b2'), '2026-11-14 10:00:00+00', '00000000-0000-0000-0000-0000000000b2');
select is(pg_temp.nflags(221), 1, 'two buyers: the second submission of the same bytes gets one flag');
select is(pg_temp.flag(221) -> 'reasons', '["duplicate_hash"]'::jsonb, 'the reason is duplicate_hash only');
select is((pg_temp.flag(221) ->> 'earlier_submission_id')::uuid, pg_temp.sid(220), 'earlier_submission_id is the first submission');
select is(pg_temp.flag(221) ->> 'earlier_photo_path', pg_temp.pth(220), 'earlier_photo_path is the first photo path');
select is(pg_temp.keys(pg_temp.flag(221)), 'earlier_photo_path,earlier_submission_id,reasons,sha256,uploaded_at',
  'a duplicate_hash-only flag has exactly these keys (no gap_seconds)');
select is(pg_temp.flag(221) ->> 'sha256', pg_temp.hx(220), 'the flag holds the shared hash');
select is((select row(f.type, f.reference_type, f.status)::text from public.flags f
  where f.type = 'photo_suspect' and f.reference_id = pg_temp.sid(221)),
  '(photo_suspect,submission,open)', 'the flag is a photo_suspect on a submission, open');
select pg_temp.up(pg_temp.pth(222)); select pg_temp.hashv(pg_temp.pth(222), pg_temp.hx(220));
select pg_temp.sub(222, pg_temp.pth(222));
select is(pg_temp.nflags(222), 1, 'the same buyer twice: the second submission gets one flag');
select is((pg_temp.flag(222) ->> 'earlier_submission_id')::uuid, pg_temp.sid(220),
  'a third copy points at the earliest completed check (smallest photo_checked_at)');
select is(pg_temp.nflags(220), 0, 'the first submission is never flagged afterwards');

-- D3: the earlier submission was rejected. Hash group 230.
select pg_temp.up(pg_temp.pth(230)); select pg_temp.hashv(pg_temp.pth(230), pg_temp.hx(230));
select pg_temp.sub(230, pg_temp.pth(230));
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'blurry')$q$, pg_temp.sid(230)), true), 'ok', 'the first submission is rejected');
select pg_temp.up(pg_temp.pth(231)); select pg_temp.hashv(pg_temp.pth(231), pg_temp.hx(230));
select pg_temp.sub(231, pg_temp.pth(231));
select is(pg_temp.nflags(231), 1, 'a rejected earlier submission still counts as a duplicate');
select is((pg_temp.flag(231) ->> 'earlier_submission_id')::uuid, pg_temp.sid(230), 'it points at the rejected submission');

-- D4: the earlier submission was approved. Hash group 240.
select pg_temp.up(pg_temp.pth(240)); select pg_temp.hashv(pg_temp.pth(240), pg_temp.hx(240));
select pg_temp.sub(240, pg_temp.pth(240));
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.approve_submission(%L, 150)$q$, pg_temp.sid(240)), true), 'ok', 'the first submission is approved');
select pg_temp.up(pg_temp.pth(241)); select pg_temp.hashv(pg_temp.pth(241), pg_temp.hx(240));
select pg_temp.sub(241, pg_temp.pth(241));
select is(pg_temp.nflags(241), 1, 'an approved earlier submission counts as a duplicate');
select is((pg_temp.flag(241) ->> 'earlier_submission_id')::uuid, pg_temp.sid(240), 'it points at the approved submission');

-- D5: two submissions pointing at one photo_path. Hash group 250.
select pg_temp.up(pg_temp.pth(250)); select pg_temp.hash(pg_temp.pth(250), 250);
select pg_temp.sub(250, pg_temp.pth(250));
select pg_temp.sub(251, pg_temp.pth(250));
select is(pg_temp.nflags(250), 0, 'the first submission of a photo path is not flagged');
select is(pg_temp.nflags(251), 1, 'two submissions with one photo_path: the second is flagged');
select is(pg_temp.flag(251) ->> 'earlier_photo_path', pg_temp.pth(250), 'the earlier photo path is the shared path');
select is((pg_temp.flag(251) ->> 'earlier_submission_id')::uuid, pg_temp.sid(250), 'and the earlier submission is the first');

-- D6: a different hash is no duplicate (one character differs from group 220).
select pg_temp.up(pg_temp.pth(260));
select pg_temp.hashv(pg_temp.pth(260), overlay(pg_temp.hx(220) placing 'f' from 64));
select pg_temp.sub(260, pg_temp.pth(260));
select is(pg_temp.nflags(260), 0, 'a different hash gives no duplicate_hash');

-- D7: an earlier object with the same bytes that no submission references does not count.
select pg_temp.up(pg_temp.pth(270)); select pg_temp.hashv(pg_temp.pth(270), pg_temp.hx(270));
select pg_temp.up(pg_temp.pth(271)); select pg_temp.hashv(pg_temp.pth(271), pg_temp.hx(270));
select pg_temp.sub(271, pg_temp.pth(271));
select is(pg_temp.nflags(271), 0, 'an orphan photo with the same bytes is not an earlier submission');

-- D8: submissions sync out of order: the second check to complete is the one flagged.
select pg_temp.up(pg_temp.pth(280), '2026-11-14 09:00:00+00'); select pg_temp.hashv(pg_temp.pth(280), pg_temp.hx(280));
select pg_temp.up(pg_temp.pth(281), '2026-11-14 10:00:00+00'); select pg_temp.hashv(pg_temp.pth(281), pg_temp.hx(280));
select pg_temp.sub(281, pg_temp.pth(281), '2026-11-14 10:00:00+00');
select pg_temp.sub(280, pg_temp.pth(280), '2026-11-14 09:00:00+00');
select is(pg_temp.nflags(281), 0, 'out of order: the later upload, whose submission synced first, is not flagged');
select is(pg_temp.nflags(280), 1, 'out of order: the earlier upload, whose submission synced second, is flagged');
select is((pg_temp.flag(280) ->> 'earlier_submission_id')::uuid, pg_temp.sid(281), 'and points at the submission that completed first');

-- Both reasons on one photo: one flag, reasons in that order, all seven keys.
select pg_temp.up(pg_temp.pth(290)); select pg_temp.hashv(pg_temp.pth(290), pg_temp.hx(290));
select pg_temp.sub(290, pg_temp.pth(290));
select pg_temp.up(pg_temp.pth(291)); select pg_temp.hashv(pg_temp.pth(291), pg_temp.hx(290));
select pg_temp.sub(291, pg_temp.pth(291), '2026-11-12 10:00:00+00');
select is(pg_temp.nflags(291), 1, 'both reasons together create one flag, not two');
select is(pg_temp.flag(291) -> 'reasons', '["duplicate_hash","time_gap"]'::jsonb, 'reasons are duplicate_hash then time_gap');
select is(pg_temp.keys(pg_temp.flag(291)),
  'captured_at,earlier_photo_path,earlier_submission_id,gap_seconds,reasons,sha256,uploaded_at',
  'a two-reason flag has all seven keys');
select is((pg_temp.flag(291) ->> 'gap_seconds')::int, 172800, 'gap_seconds = 172800');
select is((select count(*)::int from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(291)), 1,
  'exactly one photo_suspect flag row exists for the submission');
select is(pg_temp.nflags(290), 0, 'a photo with neither reason creates no flag');

-- Second flag for one submission is refused by the unique index.
select throws_ok(format($q$insert into public.flags (type, reference_type, reference_id, details)
  values ('photo_suspect', 'submission', %L, '{}')$q$, pg_temp.sid(291)), '23505', null,
  'a second photo_suspect flag for one submission fails 23505');

-- ---------------------------------------------------------------------------------------
-- C. Retry and idempotency
-- ---------------------------------------------------------------------------------------
create temp table before_retry as
select s.photo_checked_at, p.sha256, p.hashed_at, f.details, f.id as flag_id
from public.purchase_submissions s
join public.purchase_photos p on p.path = s.photo_path
join public.flags f on f.reference_id = s.id and f.type = 'photo_suspect'
where s.id = pg_temp.sid(221);
select pg_temp.hashv(pg_temp.pth(221, 'b2'), pg_temp.hx(220));
do $$ begin perform public.check_pending_purchase_photos(); perform public.check_pending_purchase_photos(); end $$;
select is(pg_temp.nflags(221), 1, 'retry: still one flag');
select is((select photo_checked_at from public.purchase_submissions where id = pg_temp.sid(221)),
  (select photo_checked_at from before_retry), 'retry: photo_checked_at unchanged');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(221, 'b2')),
  (select sha256 from before_retry), 'retry: stored hash unchanged');
select is(pg_temp.flag(221), (select details from before_retry), 'retry: the flag is not amended');
-- Even when photo_checked_at is cleared the second pass cannot add or amend a flag
-- (on conflict do nothing against the unique index).
update public.purchase_submissions set photo_checked_at = null where id = pg_temp.sid(221);
do $$ begin perform public.check_pending_purchase_photos(); end $$;
select ok(pg_temp.checked(221), 'a cleared check is redone by check_pending_purchase_photos');
select is(pg_temp.nflags(221), 1, 'redoing a check leaves one flag');
select is((select id from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(221)),
  (select flag_id from before_retry), 'and it is the same flag row');
select is(pg_temp.flag(221), (select details from before_retry), 'and it is not amended');

-- The check takes the advisory lock on the hash (it is held until the transaction ends).
select is((select count(*)::int from pg_locks
  where locktype = 'advisory' and pid = pg_backend_pid()
    and ((classid::bigint << 32) | objid::bigint) = hashtextextended(pg_temp.hx(220), 0)), 1,
  'the check holds pg_advisory_xact_lock(hashtextextended(sha256, 0))');

-- ---------------------------------------------------------------------------------------
-- B/C. check_pending_purchase_photos and Melchior
-- ---------------------------------------------------------------------------------------
do $$ begin perform public.check_pending_purchase_photos(); end $$;
select pg_temp.up(pg_temp.pth(300));
select pg_temp.sub(300, pg_temp.pth(300));
update public.purchase_photos set sha256 = pg_temp.hx(300), hashed_at = now(), phash_skipped = 'unsupported'
  where path = pg_temp.pth(300);
create temp table photo_rows_before as select count(*)::int as n from public.purchase_photos;
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
values (pg_temp.sid(301), 'melchior', '10000000-0000-0000-0000-000000000001', 1, 100, 100, null,
  '00000000-0000-0000-0000-0000000000b1', '1970-01-01 00:00:00+00');
select pg_temp.sub(302, pg_temp.pth(302));
select is(pg_temp.checked(300), false, 'a hashed photo whose check was skipped is unchecked');
select is(public.check_pending_purchase_photos(), 1,
  'check_pending_purchase_photos counts the one unchecked submission with a hashed photo');
select ok(pg_temp.checked(300), 'it is checked now');
select is(public.check_pending_purchase_photos(), 0, 'running it again returns 0');
select is(pg_temp.checked(302), false, 'an unhashed-photo submission is not counted');
select is((select photo_checked_at from public.purchase_submissions where id = pg_temp.sid(301)), null,
  'Melchior (photo_path null): photo_checked_at stays null');
select is(pg_temp.nflags(301), 0, 'Melchior: no flag, even with a 1970 capture time');
select is((select count(*)::int from public.purchase_photos), (select n from photo_rows_before), 'Melchior: no purchase_photos row is created');

-- ---------------------------------------------------------------------------------------
-- C. Flags never block anything
-- ---------------------------------------------------------------------------------------
create function public.tmp_boom() returns trigger language plpgsql as
  $$ begin raise exception 'boom'; end $$;
create trigger tmp_boom before insert on public.flags
  for each row when (new.type = 'photo_suspect') execute function public.tmp_boom();
-- (a) the check fails inside the submission trigger: the Buyer insert still succeeds.
select pg_temp.up(pg_temp.pth(310)); select pg_temp.hash(pg_temp.pth(310), 310);
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated',
  format($q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
    values (%L, 'makola', '10000000-0000-0000-0000-000000000001', 10, 0, 1000, %L, '00000000-0000-0000-0000-0000000000b1', '1970-01-01 00:00:00+00')$q$,
    pg_temp.sid(310), pg_temp.pth(310)), true),
  'ok', 'a failing check never rejects the Buyer submission insert');
select is((select count(*)::int from public.purchase_submissions where id = pg_temp.sid(310)), 1, 'the submission row is stored');
select is(pg_temp.checked(310), false, 'photo_checked_at stays null after the failed check');
select is(pg_temp.nflags(310), 0, 'no flag after the failed check');
-- (b) the check fails inside record_purchase_photo_hash: the hash is kept.
select pg_temp.up(pg_temp.pth(311));
select pg_temp.sub(311, pg_temp.pth(311), '1970-01-01 00:00:00+00');
select lives_ok($$select pg_temp.hash(pg_temp.pth(311), 311)$$, 'a failing check does not make record_purchase_photo_hash fail');
select is((select sha256 from public.purchase_photos where path = pg_temp.pth(311)), pg_temp.hx(311),
  'the stored hash stays after a failed check');
select is(pg_temp.checked(311), false, 'the submission is still unchecked');
drop trigger tmp_boom on public.flags;
drop function public.tmp_boom();
select is(public.check_pending_purchase_photos(), 2, 'check_pending_purchase_photos retries both failed checks');
select is(pg_temp.nflags(310) + pg_temp.nflags(311), 2, 'and the flags exist now');

-- Buyer inserts with the photo unhashed, hashed, and flagged all succeed.
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated',
  format($q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
    values (%L, 'makola', '10000000-0000-0000-0000-000000000001', 10, 0, 1000, %L, '00000000-0000-0000-0000-0000000000b1', now())$q$,
    pg_temp.sid(320), pg_temp.pth(320)), true),
  'ok', 'a Buyer submission insert succeeds with a photo that was never uploaded');
select pg_temp.up(pg_temp.pth(321)); select pg_temp.hash(pg_temp.pth(321), 321);
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated',
  format($q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
    values (%L, 'makola', '10000000-0000-0000-0000-000000000001', 10, 0, 1000, %L, '00000000-0000-0000-0000-0000000000b1', '2026-11-14 10:00:00+00')$q$,
    pg_temp.sid(321), pg_temp.pth(321)), true),
  'ok', 'a Buyer submission insert succeeds with a hashed photo');
select pg_temp.up(pg_temp.pth(322)); select pg_temp.hashv(pg_temp.pth(322), pg_temp.hx(321));
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000b1', 'authenticated',
  format($q$insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at)
    values (%L, 'makola', '10000000-0000-0000-0000-000000000001', 10, 0, 1000, %L, '00000000-0000-0000-0000-0000000000b1', '2026-11-14 10:00:00+00')$q$,
    pg_temp.sid(322), pg_temp.pth(322)), true),
  'ok', 'a Buyer submission insert succeeds when the photo is a duplicate (flagged)');
select is(pg_temp.nflags(322), 1, 'and the duplicate is flagged');
-- Approve and reject work whether the flag is open or the check has not run.
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.approve_submission(%L, 150)$q$, pg_temp.sid(322)), true),
  'ok', 'approve_submission works on a submission with an open photo_suspect flag');
select is((select status::text from public.purchase_submissions where id = pg_temp.sid(322)), 'approved', 'it is approved');
select is((select status::text from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(322)), 'open', 'and its flag is still open');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'unclear photo')$q$, pg_temp.sid(221)), true),
  'ok', 'reject_submission works on a submission with an open photo_suspect flag');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.approve_submission(%L, 150)$q$, pg_temp.sid(320)), true),
  'ok', 'approve_submission works on a submission whose check has not run');
select is(pg_temp.checked(320), false, 'that check has still not run');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'unclear photo')$q$, pg_temp.sid(204)), true),
  'ok', 'reject_submission works on a checked, flagged submission');
select pg_temp.sub(330, pg_temp.pth(330));
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'unclear photo')$q$, pg_temp.sid(330)), true),
  'ok', 'reject_submission works on a submission whose check has not run');

-- ---------------------------------------------------------------------------------------
-- Near duplicates (issue #57)
-- ---------------------------------------------------------------------------------------
-- A. Columns and constraints.
select col_is_null('public', 'purchase_photos', 'phash', 'phash is nullable (null until computed)');
select col_is_null('public', 'purchase_photos', 'phash_skipped', 'phash_skipped is nullable');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash)
  values ('chk/ph15.jpg', now(), repeat('a', 15))$$, '23514', null, 'a 15-character phash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash)
  values ('chk/ph17.jpg', now(), repeat('a', 17))$$, '23514', null, 'a 17-character phash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash)
  values ('chk/phup.jpg', now(), upper(repeat('a', 16)))$$, '23514', null, 'an uppercase phash fails 23514');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash)
  values ('chk/phg.jpg', now(), repeat('a', 15) || 'g')$$, '23514', null, 'a phash containing g fails 23514');
select lives_ok($$insert into public.purchase_photos (path, uploaded_at, phash)
  values ('chk/phok.jpg', now(), '0123456789abcdef')$$, 'a 16-character lowercase hex phash passes');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash_skipped)
  values ('chk/skbad.jpg', now(), 'other')$$, '23514', null, 'a phash_skipped outside the three values fails 23514');
select lives_ok($$insert into public.purchase_photos (path, uploaded_at, phash_skipped)
  values ('chk/sk1.jpg', now(), 'unsupported'), ('chk/sk2.jpg', now(), 'flat'), ('chk/sk3.jpg', now(), 'unreadable')$$,
  'unsupported, flat and unreadable pass');
select throws_ok($$insert into public.purchase_photos (path, uploaded_at, phash, phash_skipped)
  values ('chk/both.jpg', now(), repeat('a', 16), 'flat')$$, '23514', null, 'phash and phash_skipped both set fails 23514');
select lives_ok($$update public.purchase_photos set phash = 'fedcba9876543210' where path = 'chk/ok.jpg'$$,
  'phash is set once while both are null');
select throws_ok($$update public.purchase_photos set phash = '0000000000000000' where path = 'chk/ok.jpg'$$,
  '23000', null, 'changing a stored phash fails 23000');
select throws_ok($$update public.purchase_photos set phash = null where path = 'chk/ok.jpg'$$,
  '23000', null, 'clearing a stored phash fails 23000');
select throws_ok($$update public.purchase_photos set phash_skipped = 'flat' where path = 'chk/ok.jpg'$$,
  '23000', null, 'adding phash_skipped to a photo with a phash fails 23000');
select throws_ok($$update public.purchase_photos set phash_skipped = 'flat' where path = 'chk/sk1.jpg'$$,
  '23000', null, 'changing a stored phash_skipped fails 23000');
select throws_ok($$update public.purchase_photos set phash = repeat('a', 16) where path = 'chk/sk1.jpg'$$,
  '23000', null, 'setting a phash on a skipped photo fails 23000');
select is((select phash from public.purchase_photos where path = 'chk/ok.jpg'), 'fedcba9876543210',
  'the stored phash stays after the rejected changes');
select is((select phash_skipped from public.purchase_photos where path = 'chk/sk1.jpg'), 'unsupported',
  'the stored phash_skipped stays after the rejected changes');

-- A. The distance (bit_count of the XOR).
select is(public.phash_distance('0123456789abcdef', '0123456789abcdef'), 0, 'distance 0 for equal hashes');
select is(public.phash_distance('0000000000000000', '0000000000000001'), 1, 'distance 1 for hashes differing in one bit');
select is(public.phash_distance('0000000000000000', 'ffffffffffffffff'), 64, 'distance 64 for complements');
select is(public.phash_distance('0000000000000000', '000000000000001f'), 5, 'five differing bits: distance 5');
select is(public.phash_distance('0000000000000000', '000000000000003f'), 6, 'six differing bits: distance 6');
select is(public.phash_distance('8000000000000000', '0000000000000001'), 2, 'the first and the last bit count');

-- A. record_purchase_photo_phash.
select pg_temp.up(pg_temp.pth(480));
select throws_ok($$select public.record_purchase_photo_phash('no/such.jpg', repeat('a', 16), null)$$, 'P0002', null,
  'an unknown path raises P0002');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, null, null)$q$, pg_temp.pth(480)),
  '22023', null, 'neither a phash nor a reason raises 22023');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, %L, 'flat')$q$, pg_temp.pth(480), repeat('a', 16)),
  '22023', null, 'both a phash and a reason raises 22023');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, %L, null)$q$, pg_temp.pth(480), upper(repeat('a', 16))),
  '22023', null, 'an uppercase phash raises 22023');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, %L, null)$q$, pg_temp.pth(480), repeat('a', 15)),
  '22023', null, 'a 15-character phash raises 22023');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, null, 'blurry')$q$, pg_temp.pth(480)),
  '22023', null, 'an unknown reason raises 22023');
select is((select row(phash, phash_skipped)::text from public.purchase_photos where path = pg_temp.pth(480)), '(,)',
  'rejected calls store nothing');
select public.record_purchase_photo_hash(pg_temp.pth(480), pg_temp.hx(480));
select lives_ok(format($q$select public.record_purchase_photo_phash(%L, %L, null)$q$, pg_temp.pth(480), '0123456789abcdef'),
  'the first call stores the phash');
select lives_ok(format($q$select public.record_purchase_photo_phash(%L, %L, null)$q$, pg_temp.pth(480), '0123456789abcdef'),
  'a repeat with the same phash is accepted');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, %L, null)$q$, pg_temp.pth(480), 'fedcba9876543210'),
  '23000', null, 'a repeat with a different phash raises 23000');
select throws_ok(format($q$select public.record_purchase_photo_phash(%L, null, 'flat')$q$, pg_temp.pth(480)),
  '23000', null, 'a reason after a phash raises 23000');
select is((select phash from public.purchase_photos where path = pg_temp.pth(480)), '0123456789abcdef',
  'the stored phash stays');

-- pending: a photo with a sha256 but no phash decision is pending, until decided or given up.
select pg_temp.up(pg_temp.pth(481));
select public.record_purchase_photo_hash(pg_temp.pth(481), pg_temp.hx(481));
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(481)), 1,
  'a hashed photo without a phash decision is pending (hashed before the near-duplicate hash existed)');
select public.record_purchase_photo_phash(pg_temp.pth(481), null, 'flat');
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(481)), 0,
  'a photo with a reason is not pending');
select is((select count(*)::int from public.pending_purchase_photos(100) p where p = pg_temp.pth(480)), 0,
  'a photo with a phash is not pending');

-- Helpers for the scenarios: base(k) is a hash per family k; flip(h, m) flips the bits of mask m.
-- Families are about 32 bits apart, so only the photos of one family are near each other.
create function pg_temp.ph(p text, h text) returns void language sql as
  $$ select public.record_purchase_photo_phash(p, h, null) $$;
create function pg_temp.base(k int) returns text language sql as
  $$ select substr(md5('phash' || k), 1, 16) $$;
create function pg_temp.flip(h text, m bigint) returns text language sql as
  $$ select lpad(to_hex(('x' || h)::bit(64)::bigint # m), 16, '0') $$;
-- Upload, sha256 (own number), phash.
create function pg_temp.nd(n int, h text, owner text default 'b1',
  at timestamptz default '2026-11-14 10:00:00+00') returns void language sql as
  $$ select pg_temp.up(pg_temp.pth(n, owner), at);
     select public.record_purchase_photo_hash(pg_temp.pth(n, owner), pg_temp.hx(n));
     select pg_temp.ph(pg_temp.pth(n, owner), h) $$;
create function pg_temp.nsub(n int, owner text default 'b1',
  captured timestamptz default '2026-11-14 10:00:00+00') returns void language sql as
  $$ select pg_temp.sub(n, pg_temp.pth(n, owner), captured, ('00000000-0000-0000-0000-0000000000' || owner)::uuid) $$;
create function pg_temp.nid(n int) returns text language sql as
  $$ select (pg_temp.flag(n) ->> 'near_earlier_submission_id') $$;

-- C. Two buyers, distance 3.
select pg_temp.nd(500, pg_temp.base(1)); select pg_temp.nsub(500);
select is(pg_temp.nflags(500), 0, 'near: the first photo is not flagged');
select pg_temp.nd(501, pg_temp.flip(pg_temp.base(1), 7), 'b2'); select pg_temp.nsub(501, 'b2');
select is(pg_temp.nflags(501), 1, 'near, two buyers: the second photo gets one flag');
select is(pg_temp.flag(501) -> 'reasons', '["near_duplicate"]'::jsonb, 'the reason is near_duplicate only');
select is(pg_temp.nid(501), pg_temp.sid(500)::text, 'near_earlier_submission_id is the first submission');
select is(pg_temp.flag(501) ->> 'near_earlier_photo_path', pg_temp.pth(500), 'near_earlier_photo_path is the first photo');
select is((pg_temp.flag(501) ->> 'hamming_distance')::int, 3, 'hamming_distance is 3');
select is(jsonb_typeof(pg_temp.flag(501) -> 'hamming_distance'), 'number', 'hamming_distance is a JSON number');
select is(pg_temp.keys(pg_temp.flag(501)),
  'hamming_distance,near_earlier_photo_path,near_earlier_submission_id,reasons,sha256,uploaded_at',
  'a near_duplicate-only flag has exactly these keys (no earlier_* and no gap keys)');
select is(pg_temp.flag(501) ->> 'sha256', pg_temp.hx(501), 'details.sha256 is the stored hash');
select is(pg_temp.nflags(500), 0, 'the first photo is never flagged afterwards');

-- C. Boundary: distance 0 (different bytes), 5 (flagged), 6 (not flagged).
select pg_temp.nd(510, pg_temp.base(2)); select pg_temp.nsub(510);
select pg_temp.nd(511, pg_temp.base(2)); select pg_temp.nsub(511);
select is((pg_temp.flag(511) ->> 'hamming_distance')::int, 0, 'different bytes with the same phash: distance 0 is a near match');
select is(pg_temp.flag(511) -> 'reasons', '["near_duplicate"]'::jsonb, 'distance 0 with different sha256 is near_duplicate');
select pg_temp.nd(520, pg_temp.base(3)); select pg_temp.nsub(520);
select pg_temp.nd(521, pg_temp.flip(pg_temp.base(3), 31)); select pg_temp.nsub(521);
select is(pg_temp.nflags(521), 1, 'distance 5: flagged');
select is((pg_temp.flag(521) ->> 'hamming_distance')::int, 5, 'hamming_distance 5 is the largest value');
select pg_temp.nd(530, pg_temp.base(4)); select pg_temp.nsub(530);
select pg_temp.nd(531, pg_temp.flip(pg_temp.base(4), 63)); select pg_temp.nsub(531);
select is(pg_temp.nflags(531), 0, 'distance 6: no near_duplicate');
select ok(pg_temp.checked(531), 'distance 6: the check ran');
select pg_temp.nd(532, pg_temp.flip(pg_temp.base(4), -1)); select pg_temp.nsub(532);
select is(pg_temp.nflags(532), 0, 'distance 64 from the complement: no near_duplicate');

-- C. The nearest earlier photo is named; ties go to the earliest completed check.
select pg_temp.nd(540, pg_temp.flip(pg_temp.base(5), 31)); select pg_temp.nsub(540);
select pg_temp.nd(541, pg_temp.flip(pg_temp.base(5), (1::bigint << 40) | 3)); select pg_temp.nsub(541);
select pg_temp.nd(542, pg_temp.base(5)); select pg_temp.nsub(542);
select is(pg_temp.nid(542), pg_temp.sid(541)::text, 'two earlier photos in range: the nearest (distance 3) is named, not the first');
select is((pg_temp.flag(542) ->> 'hamming_distance')::int, 3, 'and its distance is reported');
select pg_temp.nd(550, pg_temp.flip(pg_temp.base(6), 1)); select pg_temp.nsub(550);
select pg_temp.nd(551, pg_temp.flip(pg_temp.base(6), 2)); select pg_temp.nsub(551);
select pg_temp.nd(552, pg_temp.base(6)); select pg_temp.nsub(552);
select is(pg_temp.nid(552), pg_temp.sid(550)::text, 'two earlier photos at the same distance: the earliest completed check is named');

-- C. Same buyer twice, the earlier one rejected, the earlier one approved.
select pg_temp.nd(560, pg_temp.base(7)); select pg_temp.nsub(560);
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'blurry')$q$, pg_temp.sid(560)), true), 'ok', 'the earlier near submission is rejected');
select pg_temp.nd(561, pg_temp.flip(pg_temp.base(7), 1)); select pg_temp.nsub(561);
select is(pg_temp.nid(561), pg_temp.sid(560)::text, 'same buyer, earlier rejected: flagged and names it');
select pg_temp.nd(570, pg_temp.base(8), 'b2'); select pg_temp.nsub(570, 'b2');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.approve_submission(%L, 150)$q$, pg_temp.sid(570)), true), 'ok', 'the earlier near submission is approved');
select pg_temp.nd(571, pg_temp.flip(pg_temp.base(8), 1), 'b2'); select pg_temp.nsub(571, 'b2');
select is(pg_temp.nid(571), pg_temp.sid(570)::text, 'same buyer, earlier approved: flagged and names it');

-- C. An earlier object no submission references does not count.
select pg_temp.nd(580, pg_temp.base(9));
select pg_temp.nd(581, pg_temp.flip(pg_temp.base(9), 1)); select pg_temp.nsub(581);
select is(pg_temp.nflags(581), 0, 'an orphan earlier photo is not an earlier submission');

-- C. Skipped photos: never flagged for near_duplicate, never the match.
select pg_temp.nd(590, pg_temp.base(10)); select pg_temp.nsub(590);
select pg_temp.up(pg_temp.pth(591)); select pg_temp.hash(pg_temp.pth(591), 591);
select pg_temp.nsub(591);
select ok(pg_temp.checked(591), 'a photo with phash_skipped is checked');
select is(pg_temp.nflags(591), 0, 'a photo with phash_skipped is not flagged near_duplicate');
select pg_temp.nd(593, pg_temp.base(11)); select pg_temp.nsub(593);
select pg_temp.up(pg_temp.pth(592)); select pg_temp.hash(pg_temp.pth(592), 592);
select pg_temp.nsub(592);
select pg_temp.nd(594, pg_temp.base(11)); select pg_temp.nsub(594);
select is(pg_temp.nid(594), pg_temp.sid(593)::text, 'a skipped photo in between is not the match; the photo with a phash is');

-- C. near_duplicate with time_gap: one flag, reasons in order, all keys of both.
select pg_temp.nd(610, pg_temp.base(13)); select pg_temp.nsub(610);
select pg_temp.nd(611, pg_temp.flip(pg_temp.base(13), 3)); select pg_temp.nsub(611, 'b1', '2026-11-12 10:00:00+00');
select is((select count(*)::int from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(611)), 1,
  'near_duplicate and time_gap create one flag');
select is(pg_temp.flag(611) -> 'reasons', '["near_duplicate","time_gap"]'::jsonb, 'reasons are near_duplicate then time_gap');
select is(pg_temp.keys(pg_temp.flag(611)),
  'captured_at,gap_seconds,hamming_distance,near_earlier_photo_path,near_earlier_submission_id,reasons,sha256,uploaded_at',
  'a near_duplicate plus time_gap flag has all eight keys');
select is((pg_temp.flag(611) ->> 'gap_seconds')::int, 172800, 'gap_seconds = 172800');

-- C. An exact copy is not reported twice: duplicate_hash only, no near_* keys.
select pg_temp.nd(620, pg_temp.base(14)); select pg_temp.nsub(620);
select pg_temp.up(pg_temp.pth(621)); select public.record_purchase_photo_hash(pg_temp.pth(621), pg_temp.hx(620));
select public.record_purchase_photo_phash(pg_temp.pth(621), pg_temp.base(14), null); select pg_temp.nsub(621);
select is(pg_temp.flag(621) -> 'reasons', '["duplicate_hash"]'::jsonb, 'identical bytes: duplicate_hash only, not near_duplicate');
select is(pg_temp.keys(pg_temp.flag(621)), 'earlier_photo_path,earlier_submission_id,reasons,sha256,uploaded_at',
  'and no near_* keys');

-- C. Retry: one flag, never amended.
create temp table before_near as
select f.details, f.id as flag_id, s.photo_checked_at from public.flags f
join public.purchase_submissions s on s.id = f.reference_id
where f.type = 'photo_suspect' and f.reference_id = pg_temp.sid(501);
select public.record_purchase_photo_phash(pg_temp.pth(501, 'b2'), pg_temp.flip(pg_temp.base(1), 7), null);
do $$ begin perform public.check_pending_purchase_photos(); perform public.check_pending_purchase_photos(); end $$;
select is(pg_temp.nflags(501), 1, 'near retry: still one flag');
select is(pg_temp.flag(501), (select details from before_near), 'near retry: the flag is not amended');
select is((select photo_checked_at from public.purchase_submissions where id = pg_temp.sid(501)),
  (select photo_checked_at from before_near), 'near retry: photo_checked_at unchanged');
update public.purchase_submissions set photo_checked_at = null where id = pg_temp.sid(501);
do $$ begin perform public.check_pending_purchase_photos(); end $$;
select is(pg_temp.nflags(501), 1, 'a redone near check leaves one flag');
select is((select id from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(501)),
  (select flag_id from before_near), 'and it is the same flag row');
select is(pg_temp.flag(501), (select details from before_near), 'and it is not amended');

-- C. A check that already ran before the phash existed is not redone and adds no flag.
select pg_temp.up(pg_temp.pth(1501)); select public.record_purchase_photo_hash(pg_temp.pth(1501), pg_temp.hx(1501));
select pg_temp.nsub(1501);
update public.purchase_submissions set photo_checked_at = '2026-11-14 10:30:00+00' where id = pg_temp.sid(1501);
select public.record_purchase_photo_phash(pg_temp.pth(1501), pg_temp.base(1), null);
do $$ begin perform public.check_pending_purchase_photos(); end $$;
select is(pg_temp.nflags(1501), 0, 'a submission checked before its phash existed gets no new flag');
select is((select photo_checked_at from public.purchase_submissions where id = pg_temp.sid(1501)),
  '2026-11-14 10:30:00+00'::timestamptz, 'and is not checked again');

-- C. Flags never block: approve and reject with an open near_duplicate flag.
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.approve_submission(%L, 150)$q$, pg_temp.sid(501)), true), 'ok',
  'approve_submission works on a submission with an open near_duplicate flag');
select is(pg_temp.as_('00000000-0000-0000-0000-0000000000a1', 'authenticated',
  format($q$select public.reject_submission(%L, 'copy')$q$, pg_temp.sid(521)), true), 'ok',
  'reject_submission works on a submission with an open near_duplicate flag');
select is((select status::text from public.flags where type = 'photo_suspect' and reference_id = pg_temp.sid(501)), 'open',
  'and the flag is still open');

-- C. Waiting for unresolved photos. Last in this block: unresolved photos block later checks
-- until they are resolved.
-- (a) an older photo (09:00) without a sha256: the later photo's check does not run.
select pg_temp.up(pg_temp.pth(640), '2026-11-14 09:00:00+00');
select pg_temp.nsub(640);
select pg_temp.nd(641, pg_temp.flip(pg_temp.base(15), 3)); select pg_temp.nsub(641);
select is(pg_temp.checked(641), false, 'an older photo is unresolved: the check does not run');
select is(pg_temp.nflags(641), 0, 'and there is no flag yet');
select public.record_purchase_photo_hash(pg_temp.pth(640), pg_temp.hx(640));
select is(pg_temp.checked(641), false, 'the older photo has a sha256 but no phash decision: still waiting');
select public.record_purchase_photo_phash(pg_temp.pth(640), pg_temp.base(15), null);
select ok(pg_temp.checked(640), 'once the older photo is resolved its own check runs');
select ok(pg_temp.checked(641), 'and the waiting check runs');
select is(pg_temp.nid(641), pg_temp.sid(640)::text, 'and the flag names the older photo');
-- (b) an older photo that gave up (10 attempts) counts as resolved.
select pg_temp.up(pg_temp.pth(650), '2026-11-14 09:00:00+00');
select pg_temp.nd(651, pg_temp.base(16)); select pg_temp.nsub(651);
select is(pg_temp.checked(651), false, 'an older photo that was never hashed: the check waits');
do $$ begin for i in 1..10 loop perform public.record_purchase_photo_failure(
  '00000000-0000-0000-0000-0000000000b1/p650.jpg', 'given up'); end loop; end $$;
select is(public.check_pending_purchase_photos(), 1, 'after 10 attempts the older photo is resolved and the check runs');
select ok(pg_temp.checked(651), 'the waiting submission is checked');
-- (c) the submission's own photo has a sha256 but no phash decision yet.
select pg_temp.up(pg_temp.pth(660)); select public.record_purchase_photo_hash(pg_temp.pth(660), pg_temp.hx(660));
select pg_temp.nsub(660);
select is(public.check_pending_purchase_photos(), 0, 'own photo without a phash decision: nothing to check');
select is(pg_temp.checked(660), false, 'own photo without a phash decision: photo_checked_at stays null');
select public.record_purchase_photo_phash(pg_temp.pth(660), pg_temp.base(17), null);
select ok(pg_temp.checked(660), 'the check runs once its own photo is resolved');
-- (d) arrival order: the later upload's submission syncs first.
select pg_temp.nd(670, pg_temp.base(18), 'b1', '2026-11-14 11:00:00+00');
select pg_temp.nd(671, pg_temp.flip(pg_temp.base(18), 1), 'b1', '2026-11-14 12:00:00+00');
select pg_temp.nsub(671, 'b1', '2026-11-14 12:00:00+00');
select pg_temp.nsub(670, 'b1', '2026-11-14 11:00:00+00');
select is(pg_temp.nflags(671), 0, 'out of order: the later upload checked first is not flagged');
select is(pg_temp.nid(670), pg_temp.sid(671)::text, 'out of order: the one checked second is flagged and names the first');

-- ---------------------------------------------------------------------------------------
-- B. Permissions
-- ---------------------------------------------------------------------------------------
select pg_temp.up(pg_temp.pth(400));
create temp table roles (name text, sub text, role text);
insert into roles values
  ('anon', null, 'anon'),
  ('an active Admin', '00000000-0000-0000-0000-0000000000a1', 'authenticated'),
  ('an active Buyer', '00000000-0000-0000-0000-0000000000b1', 'authenticated'),
  ('an active Cashier', '00000000-0000-0000-0000-0000000000c1', 'authenticated'),
  ('an inactive user', '00000000-0000-0000-0000-0000000000b3', 'authenticated');
create temp table funcs (name text, call text);
insert into funcs values
  ('pending_purchase_photos', 'select public.pending_purchase_photos(20)'),
  ('record_purchase_photo_hash', format('select public.record_purchase_photo_hash(%L, %L)', pg_temp.pth(400), pg_temp.hx(400))),
  ('record_purchase_photo_failure', format('select public.record_purchase_photo_failure(%L, ''x'')', pg_temp.pth(400))),
  ('check_pending_purchase_photos', 'select public.check_pending_purchase_photos()'),
  ('record_purchase_photo_phash', format('select public.record_purchase_photo_phash(%L, null, ''flat'')', pg_temp.pth(400)));
grant select on roles, funcs to public;
select is(pg_temp.as_(r.sub, r.role, f.call), '42501', format('%s cannot call %s (42501)', r.name, f.name))
from roles r cross join funcs f order by f.name, r.name;
select is(pg_temp.as_(null, 'service_role', f.call), 'ok', format('service_role can call %s', f.name))
from funcs f order by f.name;
select is(pg_temp.as_(null, 'service_role', format('select public.check_purchase_photo(%L)', pg_temp.sid(201))),
  '42501', 'service_role cannot call check_purchase_photo');
select is(pg_temp.as_(null, 'service_role', $$select public.phash_distance('0000000000000000', '0000000000000001')$$),
  '42501', 'service_role cannot call phash_distance');
select is_empty($$ select f.fn, r.rol from unnest(array[
    'public.check_purchase_photo(uuid)', 'public.purchase_photos_record_upload()',
    'public.purchase_submissions_check_photo()', 'public.purchase_photos_guard_update()',
    'public.phash_distance(text, text)']) f(fn),
  unnest(array['anon', 'authenticated', 'service_role']) r(rol)
  where has_function_privilege(r.rol, f.fn, 'execute') $$,
  'the check function and the trigger functions are executable by no role but their owner');
select is_empty($$ select f.fn, r.rol from unnest(array[
    'public.pending_purchase_photos(integer)', 'public.record_purchase_photo_hash(text, text)',
    'public.record_purchase_photo_failure(text, text)', 'public.check_pending_purchase_photos()',
    'public.record_purchase_photo_phash(text, text, text)']) f(fn),
  unnest(array['anon', 'authenticated']) r(rol)
  where has_function_privilege(r.rol, f.fn, 'execute') $$,
  'anon and authenticated cannot execute the four service functions');
select is_empty($$ select p.proname from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.proname in ('pending_purchase_photos', 'record_purchase_photo_hash', 'record_purchase_photo_failure',
    'check_pending_purchase_photos', 'check_purchase_photo', 'purchase_photos_record_upload',
    'purchase_submissions_check_photo', 'purchase_photos_guard_update', 'phash_distance',
    'record_purchase_photo_phash') and a.grantee = 0 $$,
  'PUBLIC holds execute on none of the new functions');

select * from finish();
rollback;
