import { badResponse } from "../data/types";
import { jsonArray } from "../data/json";
import type { Category } from "./change";

export type BatchStatus = "queued" | "active" | "depleted";

export interface Adjustment {
  id: string;
  quantityChange: number;
  category: Category;
  reason: string;
  adjustedBy: string;
  createdAt: string;
}

export interface Batch {
  id: string;
  costPrice: number;
  sellingPrice: number;
  quantityPurchased: number;
  quantityRemaining: number;
  status: BatchStatus;
  approvedAt: string | null;
  adjustments: Adjustment[];
}

const bad = badResponse;

function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad();
  return v as Record<string, unknown>;
}

const str = (v: unknown) => {
  if (typeof v !== "string") throw bad();
  return v;
};

/** A whole number, not negative. */
const quantity = (v: unknown) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw bad();
  return v;
};

const CATEGORIES: readonly string[] = ["damaged", "missing", "found", "other"];
const STATUSES: readonly string[] = ["queued", "active", "depleted"];

function parseAdjustment(raw: unknown): Adjustment {
  const r = obj(raw);
  const change = r.quantity_change;
  if (typeof change !== "number" || !Number.isInteger(change) || change === 0)
    throw bad();
  const category = r.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category))
    throw bad();
  return {
    id: str(r.id),
    quantityChange: change,
    category: category as Category,
    reason: str(r.reason),
    adjustedBy: str(r.adjusted_by),
    createdAt: str(r.created_at),
  };
}

/** Batches with their embedded history. One malformed row makes the whole answer `bad_response`. */
export function parseBatches(text: string): Batch[] {
  return jsonArray(text).map((raw) => {
    const r = obj(raw);
    const status = r.status;
    if (typeof status !== "string" || !STATUSES.includes(status)) throw bad();
    if (r.approved_at !== null && typeof r.approved_at !== "string")
      throw bad();
    if (!Array.isArray(r.stock_adjustments)) throw bad();
    return {
      id: str(r.id),
      costPrice: quantity(r.cost_price),
      sellingPrice: quantity(r.selling_price),
      quantityPurchased: quantity(r.quantity_purchased),
      quantityRemaining: quantity(r.quantity_remaining),
      status: status as BatchStatus,
      approvedAt: r.approved_at,
      adjustments: r.stock_adjustments.map(parseAdjustment),
    };
  });
}

export const batchLabel = (id: string) => id.slice(0, 8);

/** One of the item's two oldest approved batches with stock (the preview of an adjustment). */
export interface OldestBatch {
  id: string;
  approvedAt: string;
  quantityRemaining: number;
}

export function parseOldest(text: string): OldestBatch[] {
  return jsonArray(text).map((raw) => {
    const r = obj(raw);
    return {
      id: str(r.id),
      approvedAt: str(r.approved_at),
      quantityRemaining: quantity(r.quantity_remaining),
    };
  });
}
