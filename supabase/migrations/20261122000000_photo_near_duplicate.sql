-- Near-duplicate purchase photos (issue #57).
-- The Edge Function photo-integrity now also computes a 64-bit "difference hash" (dHash) of
-- the stored JPEG: the image is reduced to a 9 x 8 grid of brightness, and bit i is set when a
-- cell is brighter than its right neighbour. Re-saving, resizing and small brightness changes
-- move only a few bits. A submission whose photo is within max_phash_distance bits of an
-- earlier-checked submission's photo gets the reason near_duplicate on its one photo_suspect
-- flag. It never blocks an upload, a submission or an approval (decision #202: option A,
-- baseline JPEG only, no dependency, distance 5).

-- ---------------------------------------------------------------------------------------
-- Columns, constraints, index
-- ---------------------------------------------------------------------------------------
-- phash: null until computed. phash_skipped: why there is none (null = not decided yet).
alter table public.purchase_photos
  add column phash text,
  add column phash_skipped text,
  add constraint purchase_photos_phash_hex check (phash ~ '^[0-9a-f]{16}$'),
  add constraint purchase_photos_phash_skipped_values
    check (phash_skipped in ('unsupported', 'flat', 'unreadable')),
  add constraint purchase_photos_phash_or_skipped check (phash is null or phash_skipped is null);

-- The photos still to resolve (see check_purchase_photo): the same predicate is written in
-- pending_purchase_photos and in the check so that this index serves both.
create index purchase_photos_unresolved_idx on public.purchase_photos (uploaded_at, path)
  where hash_attempts < 10 and (sha256 is null or (phash is null and phash_skipped is null));

-- ---------------------------------------------------------------------------------------
-- Guard: phash and phash_skipped are set once, like sha256
-- ---------------------------------------------------------------------------------------
create or replace function public.purchase_photos_guard_update()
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

  if (old.phash is not null or old.phash_skipped is not null)
    and (new.phash is distinct from old.phash
      or new.phash_skipped is distinct from old.phash_skipped)
  then
    raise exception 'purchase_photos: a stored phash or phash_skipped never changes'
      using errcode = '23000';
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Distance between two hashes: the number of differing bits. Internal: executable by nobody.
-- ---------------------------------------------------------------------------------------
create function public.phash_distance(p_a text, p_b text)
returns integer
language sql
immutable
strict
set search_path = ''
as $$
  select bit_count(('x' || p_a)::bit(64) # ('x' || p_b)::bit(64))::integer
$$;

revoke all on function public.phash_distance(text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------
-- The check, with the near_duplicate reason
-- ---------------------------------------------------------------------------------------
-- A photo is "resolved" when it has a sha256 and either a phash or a phash_skipped, or when
-- its 10 attempts are used up. The check of a submission waits until its own photo and every
-- photo uploaded before it are resolved, so a missing older hash cannot cause a missed match
-- and the flag lands on the later upload.
create or replace function public.check_purchase_photo(p_submission_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Named constants of the rule, used in this function only.
  max_capture_age constant interval := interval '24 hours';
  max_capture_future constant interval := interval '5 minutes';
  max_phash_distance constant integer := 5;

  v_sha256 text;
  v_phash text;
  v_skipped text;
  v_attempts integer;
  v_path text;
  v_uploaded_at timestamptz;
  v_captured_at timestamptz;
  v_checked_at timestamptz;
  v_earlier_id uuid;
  v_earlier_path text;
  v_near_id uuid;
  v_near_path text;
  v_near_distance integer;
  v_gap interval;
  v_reasons text[] := '{}';
  v_details jsonb;
begin
  select p.sha256, p.phash, p.phash_skipped, p.hash_attempts, p.path, p.uploaded_at
  into v_sha256, v_phash, v_skipped, v_attempts, v_path, v_uploaded_at
  from public.purchase_submissions s
  join public.purchase_photos p on p.path = s.photo_path
  where s.id = p_submission_id;

  if not found or v_sha256 is null then
    return false;
  end if;

  -- Own photo not resolved yet.
  if v_phash is null and v_skipped is null and v_attempts < 10 then
    return false;
  end if;

  -- One check at a time, so the second of two matching checks sees the first's
  -- photo_checked_at (the locks are released at the end of the transaction). The global lock
  -- is for near matches, which share no hash; the lock on the hash is kept as well.
  perform pg_advisory_xact_lock(hashtextextended('photo_integrity_check', 0));
  perform pg_advisory_xact_lock(hashtextextended(v_sha256, 0));

  -- Read again after the lock: another session may have finished the check meanwhile.
  select s.photo_checked_at, s.captured_at
  into v_checked_at, v_captured_at
  from public.purchase_submissions s
  where s.id = p_submission_id;

  if v_checked_at is not null then
    return false;
  end if;

  -- An older photo that is not resolved yet: wait. The sweep resolves it and checks again.
  if exists (
    select 1
    from public.purchase_photos p
    where p.path <> v_path
      and (p.uploaded_at, p.path) < (v_uploaded_at, v_path)
      and p.hash_attempts < 10
      and (p.sha256 is null or (p.phash is null and p.phash_skipped is null))
  ) then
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
  elsif v_phash is not null then
    -- Near duplicate (not reported when the bytes are identical): the nearest photo within
    -- max_phash_distance bits among earlier-checked submissions; ties by (check time, id).
    -- A photo without a phash (skipped, or not computed) is never the match.
    select s.id, s.photo_path, public.phash_distance(p.phash, v_phash)
    into v_near_id, v_near_path, v_near_distance
    from public.purchase_submissions s
    join public.purchase_photos p on p.path = s.photo_path
    where p.phash is not null
      and s.id <> p_submission_id
      and s.photo_checked_at is not null
      and public.phash_distance(p.phash, v_phash) <= max_phash_distance
    order by public.phash_distance(p.phash, v_phash), s.photo_checked_at, s.id
    limit 1;

    if found then
      v_reasons := array_append(v_reasons, 'near_duplicate');
    end if;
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
    if 'near_duplicate' = any (v_reasons) then
      v_details := v_details || jsonb_build_object(
        'near_earlier_submission_id', v_near_id,
        'near_earlier_photo_path', v_near_path,
        'hamming_distance', v_near_distance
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

-- ---------------------------------------------------------------------------------------
-- Service-only functions
-- ---------------------------------------------------------------------------------------
-- Paths still to resolve, oldest upload first: no sha256, or a sha256 but no phash decision
-- (photos hashed before this migration). First records any purchase-photos object that has no
-- row yet.
create or replace function public.pending_purchase_photos(p_limit integer default 20)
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
  where p.hash_attempts < 10
    and (p.sha256 is null or (p.phash is null and p.phash_skipped is null))
  order by p.uploaded_at, p.path
  limit p_limit;
end;
$$;

-- Stores the near-duplicate hash, or the reason there is none (exactly one of the two), once.
-- A repeat with the same value changes nothing; a different value raises 23000. Then runs the
-- pending checks, because this photo may have been the one an older check waited for. A failure
-- there is a warning: the stored value stays.
create function public.record_purchase_photo_phash(p_path text, p_phash text, p_skipped text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phash text;
  v_skipped text;
begin
  if (p_phash is null) = (p_skipped is null) then
    raise exception 'exactly one of p_phash and p_skipped must be given' using errcode = '22023';
  end if;
  if p_phash is not null and p_phash !~ '^[0-9a-f]{16}$' then
    raise exception 'p_phash must be 16 lowercase hex characters' using errcode = '22023';
  end if;
  if p_skipped is not null and p_skipped not in ('unsupported', 'flat', 'unreadable') then
    raise exception 'p_skipped must be unsupported, flat or unreadable' using errcode = '22023';
  end if;

  select p.phash, p.phash_skipped into v_phash, v_skipped
  from public.purchase_photos p
  where p.path = p_path
  for update;

  if not found then
    raise exception 'purchase photo % not found', p_path using errcode = 'P0002';
  end if;

  if v_phash is null and v_skipped is null then
    update public.purchase_photos
    set phash = p_phash, phash_skipped = p_skipped
    where path = p_path;
  elsif v_phash is distinct from p_phash or v_skipped is distinct from p_skipped then
    raise exception 'purchase photo % already has a different phash', p_path
      using errcode = '23000';
  end if;

  begin
    perform public.check_pending_purchase_photos();
  exception when others then
    raise warning 'pending checks after phash of % failed: % (%)', p_path, sqlerrm, sqlstate;
  end;
end;
$$;

revoke all on function public.record_purchase_photo_phash(text, text, text) from public, anon, authenticated;
grant execute on function public.record_purchase_photo_phash(text, text, text) to service_role;
