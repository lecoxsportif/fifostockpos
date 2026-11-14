-- Photo integrity checks (issue #20).
-- Every purchase photo gets a server-recorded upload time (a trigger on storage.objects) and a
-- SHA-256 computed by the Edge Function photo-integrity from the stored bytes. A submission
-- whose photo repeats another submission's photo, or whose capture time is far from the upload
-- time, gets exactly one open photo_suspect flag. Flags never block an upload, a submission or
-- an approval: every trigger below catches its own errors.
--
-- A photo is tied to a submission by purchase_submissions.photo_path = storage.objects.name
-- of the purchase-photos bucket. Either can arrive first. The check (section C of the issue)
-- runs once per submission, when the photo is recorded, hashed AND a submission with that path
-- exists, whichever happens last. Calling the Edge Function in production is issue #125.

-- ---------------------------------------------------------------------------------------
-- Tables, columns, indexes
-- ---------------------------------------------------------------------------------------
create table public.purchase_photos (
  path text primary key,
  uploaded_at timestamptz not null,
  sha256 text,
  hashed_at timestamptz,
  hash_attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  constraint purchase_photos_path_not_blank check (path !~ '^\s*$'),
  constraint purchase_photos_sha256_hex check (sha256 ~ '^[0-9a-f]{64}$'),
  constraint purchase_photos_hash_pair check ((sha256 is null) = (hashed_at is null))
);

-- Not unique: the same bytes legitimately appear under several paths.
create index purchase_photos_sha256_idx on public.purchase_photos (sha256)
  where sha256 is not null;
create index purchase_submissions_photo_path_idx on public.purchase_submissions (photo_path);

-- null = not checked. Not in the insert grant of authenticated (#16), so a client cannot
-- mark itself as already checked.
alter table public.purchase_submissions add column photo_checked_at timestamptz;

-- At most one photo_suspect flag per submission. The check creates it once, with every
-- reason that holds; it is never amended (#126).
create unique index flags_one_photo_suspect_per_submission
  on public.flags (reference_id)
  where type = 'photo_suspect';

-- Closed like the other tables: no policy, no privilege for anyone but the owner and
-- service_role.
alter table public.purchase_photos enable row level security;
revoke all on table public.purchase_photos from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------
-- Append-only guards on purchase_photos
-- ---------------------------------------------------------------------------------------
create trigger purchase_photos_no_delete
  before delete on public.purchase_photos
  for each row execute function public.prevent_sales_change();
create trigger purchase_photos_no_truncate
  before truncate on public.purchase_photos
  for each statement execute function public.prevent_sales_change();

-- An update may (a) set sha256 and hashed_at once, while sha256 is null, and (b) change
-- hash_attempts and last_error. Nothing else, for every role.
create function public.purchase_photos_guard_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.path is distinct from old.path
    or new.uploaded_at is distinct from old.uploaded_at
    or new.created_at is distinct from old.created_at
  then
    raise exception 'purchase_photos: path, uploaded_at and created_at never change'
      using errcode = '23000';
  end if;

  if old.sha256 is not null
    and (new.sha256 is distinct from old.sha256 or new.hashed_at is distinct from old.hashed_at)
  then
    raise exception 'purchase_photos: a stored sha256 never changes' using errcode = '23000';
  end if;

  return new;
end;
$$;

create trigger purchase_photos_guard_update
  before update on public.purchase_photos
  for each row execute function public.purchase_photos_guard_update();

alter table public.purchase_photos enable always trigger purchase_photos_no_delete;
alter table public.purchase_photos enable always trigger purchase_photos_no_truncate;
alter table public.purchase_photos enable always trigger purchase_photos_guard_update;

revoke all on function public.purchase_photos_guard_update() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------
-- Trigger on storage.objects: the database records every upload itself
-- ---------------------------------------------------------------------------------------
-- created_at is set by Storage, so the upload time is the server's. If this raises, the
-- upload still succeeds: the error becomes a warning and pending_purchase_photos backfills
-- the row. Not `enable always`: storage.objects belongs to supabase_storage_admin, and the
-- migration role (postgres) may create a trigger on it but not alter its enabled state.
create function public.purchase_photos_record_upload()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.purchase_photos (path, uploaded_at)
  values (new.name, coalesce(new.created_at, now()))
  on conflict (path) do nothing;
  return null;
exception when others then
  raise warning 'purchase_photos_record_upload failed for %: % (%)', new.name, sqlerrm, sqlstate;
  return null;
end;
$$;

create trigger purchase_photos_record_upload
  after insert on storage.objects
  for each row
  when (new.bucket_id = 'purchase-photos')
  execute function public.purchase_photos_record_upload();

revoke all on function public.purchase_photos_record_upload() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------
-- The check (section C). Internal: executable by nobody.
-- ---------------------------------------------------------------------------------------
-- Returns true when it did the check (photo_checked_at was set), false when it did nothing
-- (no such submission, no photo, photo not hashed yet, or already checked).
create function public.check_purchase_photo(p_submission_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Named constants of the rule, used in this function only.
  max_capture_age constant interval := interval '24 hours';
  max_capture_future constant interval := interval '5 minutes';

  v_sha256 text;
  v_path text;
  v_uploaded_at timestamptz;
  v_captured_at timestamptz;
  v_checked_at timestamptz;
  v_earlier_id uuid;
  v_earlier_path text;
  v_gap interval;
  v_reasons text[] := '{}';
  v_details jsonb;
begin
  select p.sha256, p.path, p.uploaded_at
  into v_sha256, v_path, v_uploaded_at
  from public.purchase_submissions s
  join public.purchase_photos p on p.path = s.photo_path
  where s.id = p_submission_id;

  if not found or v_sha256 is null then
    return false;
  end if;

  -- One check per hash at a time, so the second of two matching checks sees the first's
  -- photo_checked_at (the lock is released at the end of the transaction).
  perform pg_advisory_xact_lock(hashtextextended(v_sha256, 0));

  -- Read again after the lock: another session may have finished the check meanwhile.
  select s.photo_checked_at, s.captured_at
  into v_checked_at, v_captured_at
  from public.purchase_submissions s
  where s.id = p_submission_id;

  if v_checked_at is not null then
    return false;
  end if;

  -- Duplicate: another submission with the same bytes whose check completed earlier.
  -- Photos no submission references never count, because this joins from submissions.
  select s.id, s.photo_path
  into v_earlier_id, v_earlier_path
  from public.purchase_submissions s
  join public.purchase_photos p on p.path = s.photo_path
  where p.sha256 = v_sha256
    and s.id <> p_submission_id
    and s.photo_checked_at is not null
  order by s.photo_checked_at, s.id
  limit 1;

  if found then
    v_reasons := array_append(v_reasons, 'duplicate_hash');
  end if;

  v_gap := v_uploaded_at - v_captured_at;
  if v_gap > max_capture_age or -v_gap > max_capture_future then
    v_reasons := array_append(v_reasons, 'time_gap');
  end if;

  update public.purchase_submissions
  set photo_checked_at = clock_timestamp()
  where id = p_submission_id;

  if cardinality(v_reasons) > 0 then
    v_details := jsonb_build_object(
      'reasons', to_jsonb(v_reasons),
      'sha256', v_sha256,
      'uploaded_at', v_uploaded_at
    );
    if 'duplicate_hash' = any (v_reasons) then
      v_details := v_details || jsonb_build_object(
        'earlier_submission_id', v_earlier_id,
        'earlier_photo_path', v_earlier_path
      );
    end if;
    if 'time_gap' = any (v_reasons) then
      v_details := v_details || jsonb_build_object(
        'captured_at', v_captured_at,
        'gap_seconds', round(extract(epoch from v_gap))::integer
      );
    end if;

    -- First writer wins; a flag is never amended.
    insert into public.flags (type, reference_type, reference_id, details)
    values ('photo_suspect', 'submission', p_submission_id, v_details)
    on conflict (reference_id) where type = 'photo_suspect' do nothing;
  end if;

  return true;
end;
$$;

revoke all on function public.check_purchase_photo(uuid) from public, anon, authenticated, service_role;

-- After a submission insert with a photo_path: run the check if the photo is hashed already.
-- Never rejects the submission: on any error the row stays, photo_checked_at stays null and
-- check_pending_purchase_photos retries.
create function public.purchase_submissions_check_photo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_purchase_photo(new.id);
  return null;
exception when others then
  raise warning 'purchase_submissions_check_photo failed for %: % (%)', new.id, sqlerrm, sqlstate;
  return null;
end;
$$;

create trigger purchase_submissions_check_photo
  after insert on public.purchase_submissions
  for each row
  when (new.photo_path is not null)
  execute function public.purchase_submissions_check_photo();

alter table public.purchase_submissions enable always trigger purchase_submissions_check_photo;

revoke all on function public.purchase_submissions_check_photo() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------
-- Service-only functions, called by the Edge Function photo-integrity
-- ---------------------------------------------------------------------------------------

-- Paths still to hash, oldest upload first. First records any purchase-photos object that has
-- no row yet (photos uploaded before this migration, or whose trigger failed).
create function public.pending_purchase_photos(p_limit integer default 20)
returns setof text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'p_limit must be between 1 and 100' using errcode = '22023';
  end if;

  insert into public.purchase_photos (path, uploaded_at)
  select o.name, coalesce(o.created_at, now())
  from storage.objects o
  where o.bucket_id = 'purchase-photos'
    and o.name !~ '^\s*$'
  on conflict (path) do nothing;

  return query
  select p.path
  from public.purchase_photos p
  where p.sha256 is null and p.hash_attempts < 10
  order by p.uploaded_at, p.path
  limit p_limit;
end;
$$;

-- Stores the hash once, then runs the check for every unchecked submission of that path. A
-- failure inside a check is a warning: the stored hash stays, check_pending_purchase_photos
-- retries.
create function public.record_purchase_photo_hash(p_path text, p_sha256 text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stored text;
  v_submission uuid;
begin
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'p_sha256 must be 64 lowercase hex characters' using errcode = '22023';
  end if;

  select p.sha256 into v_stored
  from public.purchase_photos p
  where p.path = p_path
  for update;

  if not found then
    raise exception 'purchase photo % not found', p_path using errcode = 'P0002';
  end if;

  if v_stored is null then
    update public.purchase_photos
    set sha256 = p_sha256, hashed_at = now()
    where path = p_path;
  elsif v_stored <> p_sha256 then
    raise exception 'purchase photo % already has a different sha256', p_path
      using errcode = '23000';
  end if;

  for v_submission in
    select s.id
    from public.purchase_submissions s
    where s.photo_path = p_path and s.photo_checked_at is null
    order by s.created_at, s.id
  loop
    begin
      perform public.check_purchase_photo(v_submission);
    exception when others then
      raise warning 'check of submission % failed: % (%)', v_submission, sqlerrm, sqlstate;
    end;
  end loop;
end;
$$;

create function public.record_purchase_photo_failure(p_path text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.purchase_photos
  set hash_attempts = hash_attempts + 1,
      last_error = left(p_error, 500)
  where path = p_path;

  if not found then
    raise exception 'purchase photo % not found', p_path using errcode = 'P0002';
  end if;
end;
$$;

-- Backfill for a check that failed or was skipped: checks every unchecked submission whose
-- photo is hashed and returns how many it checked.
create function public.check_pending_purchase_photos()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_submission uuid;
  v_count integer := 0;
begin
  for v_submission in
    select s.id
    from public.purchase_submissions s
    join public.purchase_photos p on p.path = s.photo_path
    where s.photo_path is not null
      and s.photo_checked_at is null
      and p.sha256 is not null
    order by p.uploaded_at, s.created_at, s.id
  loop
    begin
      if public.check_purchase_photo(v_submission) then
        v_count := v_count + 1;
      end if;
    exception when others then
      raise warning 'check of submission % failed: % (%)', v_submission, sqlerrm, sqlstate;
    end;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.pending_purchase_photos(integer) from public, anon, authenticated;
revoke all on function public.record_purchase_photo_hash(text, text) from public, anon, authenticated;
revoke all on function public.record_purchase_photo_failure(text, text) from public, anon, authenticated;
revoke all on function public.check_pending_purchase_photos() from public, anon, authenticated;
grant execute on function public.pending_purchase_photos(integer) to service_role;
grant execute on function public.record_purchase_photo_hash(text, text) to service_role;
grant execute on function public.record_purchase_photo_failure(text, text) to service_role;
grant execute on function public.check_pending_purchase_photos() to service_role;
