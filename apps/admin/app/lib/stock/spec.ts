import type { TableSpec } from "../table/params";

export const BATCHES_SPEC: TableSpec = {
  sorts: {
    batch: { columns: ["id"] },
    status: { columns: ["status"] },
    approved: { columns: ["approved_at"] },
    cost: { columns: ["cost_price"] },
    selling: { columns: ["selling_price"] },
    purchased: { columns: ["quantity_purchased"] },
    remaining: { columns: ["quantity_remaining"] },
  },
  defaultSort: "approved",
  defaultDir: "asc",
};

export const BATCHES_FILTERS = ["status"] as const;

const BATCH_SELECT =
  "inventory_batches?select=id,cost_price,selling_price,quantity_purchased,quantity_remaining,status,approved_at,stock_adjustments(id,quantity_change,category,reason,adjusted_by,created_at)";
const HISTORY_ORDER = "stock_adjustments.order=created_at.desc,id.desc";

export type BatchFilter = "live" | "depleted" | "all";

/** The table, select and filters of the batches of one item; the order and page are added later. */
export const batchesPath = (itemId: string, filter: BatchFilter) =>
  `${BATCH_SELECT}&item_id=eq.${itemId}` +
  (filter === "live"
    ? "&status=neq.depleted"
    : filter === "depleted"
      ? "&status=eq.depleted"
      : "") +
  `&${HISTORY_ORDER}`;

/** The two oldest approved batches with stock, for the preview (rule of #14). */
export const oldestPath = (itemId: string) =>
  `inventory_batches?select=id,approved_at,quantity_remaining&item_id=eq.${itemId}` +
  "&approved_at=not.is.null&quantity_remaining=gt.0&order=approved_at.asc,id.asc&limit=2";
