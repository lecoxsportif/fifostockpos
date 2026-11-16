import { AdminApiError } from "../api";

export interface ItemRow {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  reorderThreshold: number;
  targetStock: number;
  active: boolean;
  createdByBuyer: boolean;
}

const bad = () => new AdminApiError("bad_response");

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

function jsonArray(text: string): unknown[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!Array.isArray(body)) throw bad();
  return body;
}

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
      createdByBuyer:
        creator !== null &&
        creator !== undefined &&
        typeof creator === "object" &&
        (creator as Record<string, unknown>).role === "buyer",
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
  };
}

/** A lookup answer: the first row's id and name, or null for `[]`. */
export function parseLookup(text: string): { id: string; name: string } | null {
  const rows = jsonArray(text);
  if (rows.length === 0) return null;
  const r = obj(rows[0]);
  return { id: str(r.id), name: str(r.name) };
}

/** The total of `Content-Range` (`0-49/137` or `*\/0`). */
export function parseTotal(header: string | null): number {
  const m = /^(?:\*|\d+-\d+)\/(\d+)$/.exec(header ?? "");
  if (!m) throw bad();
  return Number(m[1]);
}

export function countLine(shown: number, total: number): string {
  if (shown < total) return `Showing ${shown} of ${total}`;
  return total === 1 ? "1 item" : `${total} items`;
}
