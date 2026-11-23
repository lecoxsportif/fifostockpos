import { APPROVALS_PAGE_SIZE } from "../constants";
import { badResponse } from "../data/types";

export const QUEUE_PATH =
  "purchase_submissions?select=id,mode,quantity,unit_cost,total_paid,photo_path,buyer_id,captured_at,created_at," +
  "gps_latitude,gps_longitude," +
  "items(id,name,unit,barcode,created_by,creator:profiles!created_by(role),inventory_batches(count))" +
  `&status=eq.pending&order=created_at.asc,id.asc&limit=${APPROVALS_PAGE_SIZE}`;

export const QUEUE_HEADERS = { Prefer: "count=exact" };

export const flagsPath = (ids: string[]) =>
  "flags?select=reference_id,details&type=eq.photo_suspect&status=eq.open&reference_type=eq.submission" +
  `&reference_id=in.(${ids.join(",")})`;

export interface QueueItem {
  id: string;
  name: string;
  unit: string;
  barcode: string | null;
  createdBy: string | null;
  creatorRole: string | null;
  batchCount: number;
}

export interface QueueRow {
  id: string;
  mode: "melchior" | "makola";
  quantity: number;
  unitCost: number;
  /** Null for a Melchior row (the real database stores none). */
  totalPaid: number | null;
  photoPath: string | null;
  buyerId: string;
  capturedAt: string;
  createdAt: string;
  /** Both set, or both null: where the photo was captured. */
  gps: { latitude: number; longitude: number } | null;
  item: QueueItem;
  /** The open `photo_suspect` flag's `details`, or null when it has none. */
  flag: { details: unknown } | null;
}

export interface Queue {
  rows: QueueRow[];
  total: number;
}

const bad = badResponse;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isSafeInt = (v: unknown): v is number => Number.isSafeInteger(v);
const strOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (!isStr(v)) throw bad();
  return v;
};

/** PostgREST sends `numeric` as a JSON number; a string of digits is accepted too. */
const coordinate = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw bad();
  return n;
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

function parseRow(raw: unknown): QueueRow {
  if (!isObject(raw)) throw bad();
  const { id, mode, buyer_id, captured_at, created_at } = raw;
  if (
    !isStr(id) ||
    !isStr(buyer_id) ||
    !isStr(captured_at) ||
    !isStr(created_at)
  )
    throw bad();
  if (mode !== "melchior" && mode !== "makola") throw bad();
  if (!isSafeInt(raw.quantity) || !isSafeInt(raw.unit_cost)) throw bad();
  // The database stores no total for a Melchior row and always one for Makola.
  const total = raw.total_paid ?? null;
  if (total !== null && !isSafeInt(total)) throw bad();
  if (mode === "makola" && total === null) throw bad();
  const it = raw.items;
  if (!isObject(it)) throw bad();
  if (!isStr(it.id) || !isStr(it.name) || !isStr(it.unit)) throw bad();
  const creator = it.creator ?? null;
  if (creator !== null && !isObject(creator)) throw bad();
  const batches = it.inventory_batches;
  const first = Array.isArray(batches) ? batches[0] : undefined;
  if (!isObject(first) || !isSafeInt(first.count)) throw bad();
  const latitude = coordinate(raw.gps_latitude);
  const longitude = coordinate(raw.gps_longitude);
  return {
    id,
    mode,
    quantity: raw.quantity,
    unitCost: raw.unit_cost,
    totalPaid: total,
    photoPath: strOrNull(raw.photo_path),
    buyerId: buyer_id,
    capturedAt: captured_at,
    createdAt: created_at,
    // Both or nothing: a half-recorded position is shown as not recorded.
    gps:
      latitude !== null && longitude !== null ? { latitude, longitude } : null,
    item: {
      id: it.id,
      name: it.name,
      unit: it.unit,
      barcode: strOrNull(it.barcode),
      createdBy: strOrNull(it.created_by),
      creatorRole: creator === null ? null : strOrNull(creator.role),
      batchCount: first.count,
    },
    flag: null,
  };
}

/** The rows and the total `N` of `Content-Range`; anything else is `bad_response`. */
export function parseQueue(answer: {
  status: number;
  text: string;
  contentRange: string | null;
}): Queue {
  const match =
    answer.status === 200 || answer.status === 206
      ? /^(?:\*|\d+-\d+)\/(\d+)$/.exec(answer.contentRange ?? "")
      : null;
  if (!match) throw bad();
  const total = Number(match[1]);
  const rows = jsonArray(answer.text).map(parseRow);
  if (!Number.isSafeInteger(total)) throw bad();
  return { rows, total };
}

/** The open flag of each submission id (the first one when there are several). */
export function parseFlags(text: string): Map<string, { details: unknown }> {
  const flags = new Map<string, { details: unknown }>();
  for (const f of jsonArray(text)) {
    if (!isObject(f) || !isStr(f.reference_id)) throw bad();
    if (!flags.has(f.reference_id))
      flags.set(f.reference_id, { details: f.details });
  }
  return flags;
}
