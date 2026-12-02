import { AdminApiError, type AdminApi, type AdminResponse } from "../api";
import { APPROVALS_PAGE_SIZE } from "../constants";

export const QUEUE_PATH =
  "purchase_submissions?select=id,mode,quantity,unit_cost,total_paid,photo_path,buyer_id,captured_at,created_at," +
  "profiles!buyer_id(display_name)," +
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
  /** The Buyer's name; null when none, blank or the profile was not readable. */
  buyerName: string | null;
  capturedAt: string;
  createdAt: string;
  item: QueueItem;
  /** The open `photo_suspect` flag's `details`, or null when it has none. */
  flag: { details: unknown } | null;
}

const bad = () => new AdminApiError("bad_response");

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isSafeInt = (v: unknown): v is number => Number.isSafeInteger(v);
const strOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (!isStr(v)) throw bad();
  return v;
};

async function jsonArray(res: AdminResponse): Promise<unknown[]> {
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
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
  // An object or null; anything else (or a blank name) shows the id label instead.
  const buyer = raw.profiles;
  const buyerName =
    isObject(buyer) && isStr(buyer.display_name) && buyer.display_name.trim()
      ? buyer.display_name.trim()
      : null;
  const it = raw.items;
  if (!isObject(it)) throw bad();
  if (!isStr(it.id) || !isStr(it.name) || !isStr(it.unit)) throw bad();
  const creator = it.creator ?? null;
  if (creator !== null && !isObject(creator)) throw bad();
  const batches = it.inventory_batches;
  const first = Array.isArray(batches) ? batches[0] : undefined;
  if (!isObject(first) || !isSafeInt(first.count)) throw bad();
  return {
    id,
    mode,
    quantity: raw.quantity,
    unitCost: raw.unit_cost,
    totalPaid: total,
    photoPath: strOrNull(raw.photo_path),
    buyerId: buyer_id,
    buyerName,
    capturedAt: captured_at,
    createdAt: created_at,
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
export async function parseQueue(
  res: AdminResponse,
): Promise<{ rows: QueueRow[]; total: number }> {
  const match =
    res.status === 200 || res.status === 206
      ? /^(?:\*|\d+-\d+)\/(\d+)$/.exec(res.headers.get("Content-Range") ?? "")
      : null;
  if (!match) throw bad();
  const total = Number(match[1]);
  const rows = (await jsonArray(res)).map(parseRow);
  if (!Number.isSafeInteger(total)) throw bad();
  return { rows, total };
}

async function parseFlags(
  res: AdminResponse,
): Promise<Map<string, { details: unknown }>> {
  const flags = new Map<string, { details: unknown }>();
  for (const f of await jsonArray(res)) {
    if (!isObject(f) || !isStr(f.reference_id)) throw bad();
    if (!flags.has(f.reference_id))
      flags.set(f.reference_id, { details: f.details });
  }
  return flags;
}

/** Both requests of one refresh; if either fails the whole refresh fails. */
export async function loadQueue(
  api: Pick<AdminApi, "request">,
): Promise<{ rows: QueueRow[]; total: number }> {
  const { rows, total } = await parseQueue(
    await api.request("GET", QUEUE_PATH, { headers: QUEUE_HEADERS }),
  );
  if (rows.length === 0) return { rows, total };
  const flags = await parseFlags(
    await api.request("GET", flagsPath(rows.map((r) => r.id))),
  );
  return {
    rows: rows.map((r) => ({ ...r, flag: flags.get(r.id) ?? null })),
    total,
  };
}
