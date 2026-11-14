-- Private Storage bucket for purchase photos (#19), and the only two policies on storage.objects.
--
-- Buyers add a photo under their own user id and can never replace, delete, list or download
-- it. Only an active Admin reads photos (signed URLs, listing). Nobody else has any access.
-- There is no UPDATE or DELETE policy for anyone, and no SELECT policy for buyers.
--
-- Limits (5 MiB, JPEG/PNG/WebP by declared Content-Type) are enforced by the Storage service
-- from the bucket row, not by Postgres. The global [storage] file_size_limit in config.toml
-- (CLI default 50 MiB) must stay at or above 5 MiB.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'purchase-photos',
  'purchase-photos',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Insert: an active buyer, into their own folder, one folder level, a safe file name.
-- current_app_role() is null for no role, no profile or an inactive profile.
create policy purchase_photos_insert_buyer on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'purchase-photos'
    and (select public.current_app_role()) = 'buyer'
    and name ~ ('^' || (select auth.uid())::text || '/[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$')
  );

-- Select: an active Admin reads (signed URLs, download, list).
create policy purchase_photos_select_admin on storage.objects
  for select to authenticated
  using (
    bucket_id = 'purchase-photos'
    and (select public.current_app_role()) = 'admin'
  );
