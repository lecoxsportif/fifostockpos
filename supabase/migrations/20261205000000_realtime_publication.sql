-- Realtime for the mobile Admin lists (issue #165). The Admin approvals queue and the Open flags
-- list listen to postgres_changes on these two tables and answer every change by re-reading the
-- list over REST; the event itself is never shown. Row-level security applies to Realtime, so
-- only an active Admin receives rows (purchase_submissions_select_admin, flags_select_admin).
-- Adds exactly public.purchase_submissions and public.flags to supabase_realtime and nothing
-- else. It does not touch the powersync publication (#22). Safe to run twice, and on a stack
-- where the publication does not exist (nothing is created then: Realtime is not installed).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'purchase_submissions'
    ) then
      alter publication supabase_realtime add table public.purchase_submissions;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'flags'
    ) then
      alter publication supabase_realtime add table public.flags;
    end if;
  end if;
end
$$;
