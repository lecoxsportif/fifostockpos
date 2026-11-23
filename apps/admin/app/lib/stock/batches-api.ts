import { isUuid, read, rpc } from "../data/server";
import { badInput } from "../data/types";
import { ADJUST_REASON_MAX } from "../constants";
import { parseTableState } from "../table/params";
import { pagedRead, type Paged } from "../table/server";
import { CATEGORIES } from "./change";
import {
  parseBatches,
  parseOldest,
  type Batch,
  type OldestBatch,
} from "./rows";
import {
  BATCHES_SPEC,
  batchesPath,
  oldestPath,
  type BatchFilter,
} from "./spec";

export async function listBatches(
  token: string,
  itemId: string,
  query: URLSearchParams,
): Promise<Paged<Batch>> {
  if (!isUuid(itemId)) throw badInput();
  const status = query.get("status");
  const filter: BatchFilter =
    status === "depleted" || status === "all" ? status : "live";
  return pagedRead(
    token,
    batchesPath(itemId, filter),
    BATCHES_SPEC,
    parseTableState(query, BATCHES_SPEC),
    parseBatches,
  );
}

export async function oldestBatches(
  token: string,
  itemId: string,
): Promise<{ rows: OldestBatch[] }> {
  if (!isUuid(itemId)) throw badInput();
  return { rows: parseOldest((await read(token, oldestPath(itemId))).text) };
}

/** `adjust_stock`: the body is rebuilt from the known fields. */
export async function adjustStock(
  token: string,
  body: Record<string, unknown> | null,
): Promise<{ done: true }> {
  if (
    !body ||
    !isUuid(body.batch_id) ||
    !isUuid(body.adjustment_id) ||
    typeof body.quantity_change !== "number" ||
    !Number.isSafeInteger(body.quantity_change) ||
    typeof body.category !== "string" ||
    !(CATEGORIES as readonly string[]).includes(body.category) ||
    typeof body.reason !== "string" ||
    body.reason.trim() === "" ||
    body.reason.length > ADJUST_REASON_MAX
  )
    throw badInput();
  await rpc(token, "adjust_stock", {
    batch_id: body.batch_id,
    quantity_change: body.quantity_change,
    category: body.category,
    reason: body.reason,
    adjustment_id: body.adjustment_id,
  });
  return { done: true };
}
