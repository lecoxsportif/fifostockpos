-- Logical replication publication for the PowerSync Service (issue #22).
-- Exactly the tables a phone may be sent something from. The sync configuration
-- (powersync/sync-config.yaml) decides which rows and columns, per role: the replication role
-- bypasses row-level security, so the sync config is the security boundary.
-- Views cannot be replicated, which is why shifts and item_price_state are tables here.
-- Never published: inventory_batches, sale_line_allocations, sale_line_shortfalls,
-- refund_allocations, flags, purchase_photos.
-- Contains no role, password or secret. The replication role itself is created only by
-- powersync/setup.sql (local) or by the production setup (#47).
create publication powersync for table
  public.profiles,
  public.items,
  public.purchase_submissions,
  public.sales,
  public.sale_lines,
  public.refunds,
  public.shifts,
  public.item_price_state;
