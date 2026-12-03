begin;
select plan(11);

-- #165: the two Admin list tables are in supabase_realtime, and only they were added.
select ok(exists (select 1 from pg_publication where pubname = 'supabase_realtime'),
  'the supabase_realtime publication exists');
select is((select count(*)::int from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'purchase_submissions'),
  1, 'purchase_submissions is in supabase_realtime');
select is((select count(*)::int from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'flags'),
  1, 'flags is in supabase_realtime');
select is((select count(*)::int from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename in ('items', 'inventory_batches', 'sales')),
  0, 'items, inventory_batches and sales are not in supabase_realtime');
select is((select array_agg(tablename::text order by tablename) from pg_publication_tables
  where pubname = 'supabase_realtime'),
  array['flags', 'purchase_submissions'], 'supabase_realtime holds exactly those two tables');
select is((select puballtables from pg_publication where pubname = 'supabase_realtime'),
  false, 'supabase_realtime is not FOR ALL TABLES');

-- The PowerSync publication is unchanged: its eight tables, flags still not among them.
select is((select array_agg(tablename::text order by tablename) from pg_publication_tables
  where pubname = 'powersync'),
  array['item_price_state', 'items', 'profiles', 'purchase_submissions', 'refunds',
        'sale_lines', 'sales', 'shifts'],
  'the powersync publication still has exactly its eight tables');
select is((select count(*)::int from pg_publication_tables where pubname = 'powersync'),
  8, 'the powersync publication has eight tables');
select is((select count(*)::int from pg_publication_tables
  where pubname = 'powersync' and tablename = 'flags'),
  0, 'flags is still not in the powersync publication');

-- Safe to run twice: the migration adds nothing the second time.
-- (the migration's block, repeated: a test cannot run a file)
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
select is((select count(*)::int from pg_publication_tables where pubname = 'supabase_realtime'),
  2, 'running the migration again changes nothing');

-- The RLS that guards the events exists (a Buyer or Cashier receives nothing for others).
select is((select count(*)::int from pg_policies
  where schemaname = 'public' and policyname in ('purchase_submissions_select_admin', 'flags_select_admin')),
  2, 'the Admin select policies the events rely on exist');

select * from finish();
rollback;
