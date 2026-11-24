import { badResponse } from "../data/types";
import { jsonArray } from "../data/json";

export interface ItemRow {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  reorderThreshold: number;
  targetStock: number;
  active: boolean;
  /** `admin`, `buyer`, `cashier`; null when `created_by` is null or its profile is gone */
  creatorRole: string | null;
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
const num = (v: unknown) => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad();
  return v;
};

/** The rows of a list answer; anything else is `bad_response`. */
export function parseItemRows(text: string): ItemRow[] {
  return jsonArray(text).map((raw) => {
    const r = obj(raw);
    const creator = r.creator;
    if (typeof r.active !== "boolean") throw bad();
    if (r.barcode !== null && typeof r.barcode !== "string") throw bad();
    return {
      id: str(r.id),
      name: str(r.name),
      barcode: r.barcode as string | null,
      unit: str(r.unit),
      reorderThreshold: num(r.reorder_threshold),
      targetStock: num(r.target_stock),
      active: r.active,
      creatorRole:
        r.created_by !== null &&
        creator !== null &&
        creator !== undefined &&
        typeof creator === "object" &&
        typeof (creator as Record<string, unknown>).role === "string"
          ? ((creator as Record<string, unknown>).role as string)
          : null,
    };
  });
}

/** The stored item of an edit read or write: the first row, or null for `[]`. */
export function parseStoredItem(text: string) {
  const rows = jsonArray(text);
  if (rows.length === 0) return null;
  const r = obj(rows[0]);
  if (typeof r.active !== "boolean") throw bad();
  if (r.barcode !== null && typeof r.barcode !== "string") throw bad();
  return {
    id: str(r.id),
    name: str(r.name),
    barcode: r.barcode as string | null,
    unit: str(r.unit),
    reorder_threshold: num(r.reorder_threshold),
    target_stock: num(r.target_stock),
    active: r.active,
    merged_into: typeof r.merged_into === "string" ? r.merged_into : null,
  };
}

/** A lookup answer: the first row's id and name, or null for `[]`. */
export function parseLookup(text: string): { id: string; name: string } | null {
  const rows = jsonArray(text);
  if (rows.length === 0) return null;
  const r = obj(rows[0]);
  return { id: str(r.id), name: str(r.name) };
}
