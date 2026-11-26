-- Audit item creation and edits by an Admin (issue #62).
-- An Admin creates and edits items by direct writes (POST/PATCH items), so the entries are
-- written by row triggers on public.items, in the same transaction as the write: if the audit
-- insert fails, the item write fails with it. Only an active Admin (auth.uid() is an active
-- admin profile) is audited: a Buyer's insert is recorded by created_by, and the seed script,
-- migrations, service_role and the owner have no auth.uid(). Uses audit_write (#45).

alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'submission_approved', 'submission_rejected', 'stock_adjusted', 'flag_resolved',
  'user_created', 'user_role_changed', 'user_deactivated', 'user_reactivated',
  'items_merged',
  'item_created', 'item_updated', 'item_deactivated', 'item_reactivated'));

-- Both triggers record the six audited fields as stored (numeric columns stay JSON numbers).
-- Never created_by, a price, a cost or an e-mail.

create function public.audit_items_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_app_role() = 'admin' then
    perform public.audit_write(
      auth.uid(), 'item_created', 'item', new.id, null, jsonb_build_object('name', new.name, 'barcode', new.barcode, 'unit', new.unit,
        'reorder_threshold', new.reorder_threshold, 'target_stock', new.target_stock,
        'active', new.active));
  end if;
  return null;
end;
$$;

create function public.audit_items_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
begin
  -- A merge (#58) writes its own items_merged entry; it is not an item edit.
  if new.merged_into is distinct from old.merged_into then
    return null;
  end if;
  if public.current_app_role() is distinct from 'admin' then
    return null;
  end if;
  if new.name is not distinct from old.name
    and new.barcode is not distinct from old.barcode
    and new.unit is not distinct from old.unit
    and new.reorder_threshold is not distinct from old.reorder_threshold
    and new.target_stock is not distinct from old.target_stock
    and new.active is not distinct from old.active then
    return null;
  end if;

  if new.active is distinct from old.active
    and new.name is not distinct from old.name
    and new.barcode is not distinct from old.barcode
    and new.unit is not distinct from old.unit
    and new.reorder_threshold is not distinct from old.reorder_threshold
    and new.target_stock is not distinct from old.target_stock then
    v_action := case when new.active then 'item_reactivated' else 'item_deactivated' end;
  else
    v_action := 'item_updated';
  end if;

  perform public.audit_write(
    auth.uid(), v_action, 'item', new.id,
    jsonb_build_object('name', old.name, 'barcode', old.barcode, 'unit', old.unit,
        'reorder_threshold', old.reorder_threshold, 'target_stock', old.target_stock,
        'active', old.active),
    jsonb_build_object('name', new.name, 'barcode', new.barcode, 'unit', new.unit,
        'reorder_threshold', new.reorder_threshold, 'target_stock', new.target_stock,
        'active', new.active));
  return null;
end;
$$;

create trigger audit_items_insert
  after insert on public.items
  for each row execute function public.audit_items_insert();
create trigger audit_items_update
  after update on public.items
  for each row execute function public.audit_items_update();
alter table public.items enable always trigger audit_items_insert;
alter table public.items enable always trigger audit_items_update;

revoke all on function public.audit_items_insert() from public, anon, authenticated, service_role;
revoke all on function public.audit_items_update() from public, anon, authenticated, service_role;
