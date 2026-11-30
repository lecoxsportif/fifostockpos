-- #117: refresh the cash_variance flag when recalculate_shift changes a closed shift's
-- variance.
--
-- Flags stay immutable (#13). Instead of one cash_variance flag per shift, a shift may have
-- a chain of them. Rule, evaluated by raise_cash_variance_flag inside recalculate_shift and
-- close_shift, which already hold the `for update` lock on the shift row (so concurrent
-- calls are serialised and see each other's flags):
--   raise a new flag when the variance is not 0 and the shift has no flag, or the most
--   recent flag of the shift (greatest created_at, ties by id) has details.cash_variance
--   different from the new variance. Otherwise raise nothing.
-- A new flag carries `supersedes_flag_id`, the id of the flag it replaces, when there is
-- one. The older flag is never edited and never auto-resolved, open or resolved: the Admin
-- resolves it. A variance that returns to 0 raises nothing (the live figure is in
-- admin_shifts); if it then goes back to the variance of the latest flag, nothing is raised
-- either, because the Admin already has that flag.

drop index public.flags_one_per_shift;

create or replace function public.raise_cash_variance_flag(
  p_shift_id uuid, p_counted numeric, p_expected numeric, p_variance numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  latest public.flags;
begin
  select f.* into latest
  from public.flags f
  where f.type = 'cash_variance' and f.reference_id = p_shift_id
  order by f.created_at desc, f.id desc
  limit 1;

  if p_variance = 0 then
    return;
  end if;
  if latest.id is not null
    and (latest.details ->> 'cash_variance')::numeric is not distinct from p_variance then
    return;
  end if;

  -- clock_timestamp(), not the default now(): two flags of one shift raised in one
  -- transaction must still order by creation.
  insert into public.flags (type, reference_type, reference_id, details, created_at)
  values (
    'cash_variance', 'shift', p_shift_id,
    jsonb_build_object(
      'counted_cash', p_counted,
      'expected_cash', p_expected,
      'cash_variance', p_variance
    ) || case when latest.id is not null
      then jsonb_build_object('supersedes_flag_id', latest.id)
      else '{}'::jsonb end,
    clock_timestamp()
  );
end;
$$;

revoke all on function public.raise_cash_variance_flag(uuid, numeric, numeric, numeric)
  from public, anon, authenticated;
