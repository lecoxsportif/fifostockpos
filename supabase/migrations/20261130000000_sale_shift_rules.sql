-- #107: a sale can only be recorded against a real shift that belongs to the same cashier
-- and was open at the sale's device_time, enforced for every caller (service key included).
--
-- Foreign key: sales.shift_id references shifts (id) on delete restrict. If the database
-- holds sales with an unknown shift_id, this migration fails loudly on the foreign key
-- validation and deletes nothing: fix or restore the missing shifts, then run it again.
alter table public.sales
  add constraint sales_shift_id_fkey
  foreign key (shift_id) references public.shifts (id) on delete restrict;

-- Before-insert rule. Trigger names fire alphabetically, and `sales_shift_rules` sorts after
-- `sales_before_insert`, so cashier_id is already the final value (auth.uid() for a
-- signed-in caller) when it is compared with the shift's cashier.
--
-- security definer with an empty search_path (like close_shift): since #16 Cashiers have no
-- select on shifts, so an invoker trigger would fail 42501 for every cashier sale.
--
-- 1. A sale id that already exists returns early: the trigger runs before the conflict check
--    of `on conflict (id) do nothing`, and a re-sent sale must stay a silent no-op even if the
--    shift has closed since, or the re-sent shift_id / device_time differ.
-- 2. A shift_id that is not in shifts is left for the foreign key (23503).
-- 3. Another cashier's shift fails 42501. A null cashier_id (no signed-in user and none sent)
--    is left for the not-null constraint (23502).
-- 4. device_time must be >= opened_at and, when the shift is closed, <= closed_at (both
--    inclusive, compared as stored with no clock-drift tolerance) or it fails 23514. An open
--    shift has no upper bound.
create function public.sales_shift_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sh public.shifts;
begin
  if exists (select 1 from public.sales s where s.id = new.id) then
    return new;
  end if;

  select * into sh from public.shifts s where s.id = new.shift_id;
  if not found then
    return new;
  end if;

  if new.cashier_id is not null and sh.cashier_id <> new.cashier_id then
    raise exception 'shift belongs to another cashier' using errcode = '42501';
  end if;

  if new.device_time < sh.opened_at
     or (sh.closed_at is not null and new.device_time > sh.closed_at) then
    raise exception 'sale device_time is outside the shift window' using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger sales_shift_rules
  before insert on public.sales
  for each row execute function public.sales_shift_rules();

revoke all on function public.sales_shift_rules() from public, anon, authenticated;
