import { AdminApiError } from "../api";
import { FLAGS_PAGE_SIZE } from "../constants";

export const FLAG_TYPES = [
  "refund",
  "price_variance",
  "cash_variance",
  "oversell",
  "photo_suspect",
] as const;
export type FlagType = (typeof FLAG_TYPES)[number];
export type FlagStatus = "open" | "resolved";

export const TYPE_LABEL: Record<FlagType, string> = {
  refund: "Refund",
  price_variance: "Price variance",
  cash_variance: "Cash variance",
  oversell: "Oversell",
  photo_suspect: "Photo suspect",
};

/** The label of a type; a type this app does not know is shown as the server wrote it. */
export const typeLabel = (type: string) =>
  (TYPE_LABEL as Record<string, string | undefined>)[type] ?? type;

export interface FlagRow {
  id: string;
  type: string;
  referenceId: string;
  /** Whatever the database holds; read only through the summary functions. */
  details: unknown;
  status: FlagStatus;
  createdAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  note: string | null;
}

export const FLAG_SELECT =
  "id,type,reference_type,reference_id,details,status,resolved_by,resolved_at,resolution_note,created_at";

/** One page. `limit` is a whole number of pages for a refresh of what is already shown. */
export const flagsPath = (
  status: FlagStatus,
  type: FlagType | null,
  limit: number = FLAGS_PAGE_SIZE,
  offset = 0,
) =>
  `flags?select=${FLAG_SELECT}&status=eq.${status}` +
  (type === null ? "" : `&type=eq.${type}`) +
  `&order=${status === "open" ? "created_at" : "resolved_at"}.desc,id.desc` +
  `&limit=${limit}&offset=${offset}`;

export const flagPath = (id: string) =>
  `flags?select=${FLAG_SELECT}&id=eq.${id}`;

export const RESOLVE_PATH = "rpc/resolve_flag";

const bad = () => new AdminApiError("bad_response");

const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (!isStr(v)) throw bad();
  return v;
};

function parseRow(raw: unknown): FlagRow {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad();
  const r = raw as Record<string, unknown>;
  if (
    !isStr(r.id) ||
    !isStr(r.type) ||
    !isStr(r.reference_id) ||
    !isStr(r.created_at)
  )
    throw bad();
  if (r.status !== "open" && r.status !== "resolved") throw bad();
  return {
    id: r.id,
    type: r.type,
    referenceId: r.reference_id,
    details: r.details,
    status: r.status,
    createdAt: r.created_at,
    resolvedBy: strOrNull(r.resolved_by),
    resolvedAt: strOrNull(r.resolved_at),
    note: strOrNull(r.resolution_note),
  };
}

/** The rows of a flags answer; anything else is `bad_response`. */
export function parseFlags(text: string): FlagRow[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!Array.isArray(body)) throw bad();
  return body.map(parseRow);
}

/** First occurrence wins: a flag can move between pages while others are raised or resolved. */
export function dedupe(rows: FlagRow[]): FlagRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

/** `Admin <first 8 characters>`: profiles has no name (#168). */
export const resolverLabel = (resolvedBy: string | null) =>
  resolvedBy === null ? "Admin (unknown)" : `Admin ${resolvedBy.slice(0, 8)}`;
