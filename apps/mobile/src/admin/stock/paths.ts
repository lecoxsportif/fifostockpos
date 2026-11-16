import { DEPLETED_PAGE_SIZE, LIVE_BATCH_CAP } from "../constants";

const BATCH_SELECT =
  "inventory_batches?select=id,cost_price,selling_price,quantity_purchased,quantity_remaining,status,approved_at,stock_adjustments(id,quantity_change,category,reason,adjusted_by,created_at)";
const HISTORY_ORDER = "stock_adjustments.order=created_at.desc,id.desc";

export const itemPath = (id: string) =>
  `items?select=id,name,unit,active&id=eq.${id}`;

/** Queued and active batches, FIFO: oldest approval first, ties by id, never approved last. */
export const liveBatchesPath = (id: string) =>
  `${BATCH_SELECT}&item_id=eq.${id}&status=neq.depleted&order=approved_at.asc.nullslast,id.asc&${HISTORY_ORDER}&limit=${LIVE_BATCH_CAP}`;

/** One page of depleted batches, newest approval first. Sent with `Prefer: count=exact`. */
export const depletedBatchesPath = (id: string, offset: number) =>
  `${BATCH_SELECT}&item_id=eq.${id}&status=eq.depleted&order=approved_at.desc,id.desc&${HISTORY_ORDER}&limit=${DEPLETED_PAGE_SIZE}&offset=${offset}`;

export const ADJUST_PATH = "rpc/adjust_stock";
