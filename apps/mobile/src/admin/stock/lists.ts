import { AdminApiError } from "../api";

/** The server returns at most this many rows per request. */
export const LIST_PAGE_SIZE = 1000;

const SELECT_ORDER = "order=name.asc,id.asc";

export const alertsPath = (offset: number) =>
  `admin_low_stock?select=id,name,unit,total_stock,reorder_threshold&${SELECT_ORDER}&limit=${LIST_PAGE_SIZE}&offset=${offset}`;

export const shoppingPath = (offset: number) =>
  `admin_shopping_list?select=id,name,unit,total_stock,target_stock,quantity_needed&${SELECT_ORDER}&limit=${LIST_PAGE_SIZE}&offset=${offset}`;

export interface AlertRow {
  id: string;
  name: string;
  unit: string;
  totalStock: number;
  reorderThreshold: number;
}

export interface ShoppingRow {
  id: string;
  name: string;
  unit: string;
  totalStock: number;
  targetStock: number;
  quantityNeeded: number;
}

const bad = () => new AdminApiError("bad_response");

const str = (v: unknown) => {
  if (typeof v !== "string") throw bad();
  return v;
};

/** A whole number, not negative. */
const qty = (v: unknown) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw bad();
  return v;
};

function rows(text: string): Array<Record<string, unknown>> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!Array.isArray(body)) throw bad();
  return body.map((r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) throw bad();
    return r as Record<string, unknown>;
  });
}

/** One malformed row makes the whole answer `bad_response`: never a half list. */
export function parseAlerts(text: string): AlertRow[] {
  return rows(text).map((r) => ({
    id: str(r.id),
    name: str(r.name),
    unit: str(r.unit),
    totalStock: qty(r.total_stock),
    reorderThreshold: qty(r.reorder_threshold),
  }));
}

export function parseShopping(text: string): ShoppingRow[] {
  return rows(text).map((r) => ({
    id: str(r.id),
    name: str(r.name),
    unit: str(r.unit),
    totalStock: qty(r.total_stock),
    targetStock: qty(r.target_stock),
    quantityNeeded: qty(r.quantity_needed),
  }));
}
