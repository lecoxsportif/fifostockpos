import { makolaUnitCost } from "@fifostockpos/shared";
import {
  createConnector,
  type FailedUploadRow,
  type UploadConnector,
} from "./connector";
import {
  PendingUploadsError,
  PhotoFileMissingError,
  ValidationError,
  type ValidationIssue,
} from "./errors";
import { ensureOwner } from "./ownership";
import { parseTimestamp } from "./timestamps";
import {
  createPhotoRunner,
  type PhotoRunner,
  type PhotoUploadRow,
  type PhotoUploadStatus,
} from "./photos/runner";
import type {
  AuthSession,
  FetchLike,
  LocalDatabase,
  LocalTransaction,
  NewId,
  PhotoFiles,
  Row,
  SyncStatusInfo,
} from "./types";
import {
  validateCloseShift,
  validateNewItem,
  validateOpenShift,
  validateRefunds,
  validateSale,
  validateSubmission,
  type NewItemInput,
  type RefundInput,
  type SaleInput,
  type SubmissionInput,
} from "./validation";

export interface DataLayerOptions {
  db: LocalDatabase;
  session: AuthSession;
  fetch: FetchLike;
  supabaseUrl: string;
  supabaseAnonKey: string;
  powersyncUrl: string;
  /** Defaults to SQLite's own `uuid()` (UUID v4), never crypto.randomUUID. */
  newId?: NewId;
  now?: () => string;
  /**
   * File access for the Makola photo queue. Without it `recordMakola` throws and no
   * upload runner exists.
   */
  photoFiles?: PhotoFiles;
}

export interface MakolaInput {
  id?: string;
  itemId: string;
  quantity: number;
  totalPaid: number;
  photo: {
    /** The `file://` URI from LiveCamera. */
    path: string;
    capturedAt: string;
    gps: { latitude: number; longitude: number } | null;
  };
}

// ---- Row mapping: numbers always pass through Number() ---------------------

const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);
const strOrNull = (v: unknown): string | null =>
  v === null || v === undefined ? null : String(v);

export interface Item {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  active: boolean;
}
const mapItem = (r: Row): Item => ({
  id: String(r.id),
  name: String(r.name),
  barcode: strOrNull(r.barcode),
  unit: String(r.unit),
  active: r.active === true || Number(r.active) === 1,
});

export interface PriceState {
  itemId: string;
  currentPrice: number | null;
  stockState: string;
}

export interface Shift {
  id: string;
  openedAt: string;
  openingFloat: number;
  closedAt: string | null;
  countedCash: number | null;
}
const mapShift = (r: Row): Shift => ({
  id: String(r.id),
  openedAt: String(r.opened_at),
  openingFloat: num(r.opening_float),
  closedAt: strOrNull(r.closed_at),
  countedCash: numOrNull(r.counted_cash),
});

export interface SaleLineRecord {
  id: string;
  saleId: string;
  itemId: string;
  quantity: number;
  chargedUnitPrice: number;
  /** null when the item is not on this phone (for example it became inactive). */
  item: Item | null;
}
export interface SaleRecord {
  id: string;
  cashierId: string;
  shiftId: string;
  deviceTime: string;
  paymentMethod: string;
  paymentReference: string | null;
  createdAt: string | null;
  lines: SaleLineRecord[];
}

export interface Refund {
  id: string;
  saleLineId: string;
  quantity: number;
  reason: string;
  refundMethod: string;
  deviceTime: string;
}
const mapRefund = (r: Row): Refund => ({
  id: String(r.id),
  saleLineId: String(r.sale_line_id),
  quantity: num(r.quantity),
  reason: String(r.reason),
  refundMethod: String(r.refund_method),
  deviceTime: String(r.device_time),
});

/** One row of the sales list of a shift. `totalPesewas` is null above 9007199254740991. */
export interface SaleListRow {
  id: string;
  deviceTime: string;
  paymentMethod: string;
  lineCount: number;
  totalPesewas: number | null;
}
export interface SaleDetailRefund {
  id: string;
  quantity: number;
  reason: string;
  refundMethod: string;
  deviceTime: string;
}
export interface SaleDetailLine {
  id: string;
  itemId: string;
  /** null when the item is not on this phone. */
  itemName: string | null;
  unit: string | null;
  quantity: number;
  chargedUnitPrice: number;
  refundedQuantity: number;
  refundableQuantity: number;
  refunds: SaleDetailRefund[];
}
export interface SaleDetail {
  id: string;
  shiftId: string;
  deviceTime: string;
  paymentMethod: string;
  lines: SaleDetailLine[];
}

/**
 * Why the server does not have a whole sale (#153): its own row failed for good
 * (`not_accepted`), or only some of its lines did (`part_accepted`).
 */
export type SaleRejection = "not_accepted" | "part_accepted";
export interface SaleRejectionRow {
  saleId: string;
  rejection: SaleRejection;
}

/** Time order, as `shifts.current()` and `MY_SUBMISSIONS_SQL` use it. */
const timeOrder = (column: string) =>
  `replace(substr(${column}, 1, 19), 'T', ' ')`;

// One SELECT each, so a sale is never seen without the lines of its transaction.
const SALES_FOR_SHIFT_SQL = `SELECT s.id AS id, s.device_time AS device_time,
    s.payment_method AS payment_method,
    l.id AS line_id, l.quantity AS quantity, l.charged_unit_price AS price
  FROM sales s LEFT JOIN sale_lines l ON l.sale_id = s.id
  WHERE s.shift_id = ? AND s.cashier_id = ?
  ORDER BY ${timeOrder("s.device_time")} DESC, s.id, l.rowid`;

const SALE_DETAIL_SQL = `SELECT s.id AS id, s.shift_id AS shift_id, s.device_time AS device_time,
    s.payment_method AS payment_method,
    l.id AS line_id, l.item_id AS item_id, l.quantity AS quantity,
    l.charged_unit_price AS price, i.name AS item_name, i.unit AS item_unit,
    r.id AS refund_id, r.quantity AS refund_quantity, r.reason AS refund_reason,
    r.refund_method AS refund_method, r.device_time AS refund_time
  FROM sales s
  LEFT JOIN sale_lines l ON l.sale_id = s.id
  LEFT JOIN items i ON i.id = l.item_id
  LEFT JOIN refunds r ON r.sale_line_id = l.id
  WHERE s.id = ? AND s.cashier_id = ?
  ORDER BY l.rowid, ${timeOrder("r.device_time")}, r.id`;

// Derived live from `failed_uploads` (#23): a permanent `rejected` or `skipped` row of the
// sale, or of one of its lines (their payload carries `sale_id`). Transient failures never
// reach that table. `json_valid` guards the extract against a payload that is not JSON.
const REJECTED_SALES_SQL = (where: string) => `SELECT s.id AS sale_id,
    CASE WHEN EXISTS (
      SELECT 1 FROM failed_uploads f
      WHERE f.table_name = 'sales' AND f.record_id = s.id
        AND f.reason IN ('rejected', 'skipped'))
    THEN 'not_accepted' ELSE 'part_accepted' END AS rejection
  FROM sales s
  WHERE ${where} AND s.cashier_id = ? AND (
    EXISTS (
      SELECT 1 FROM failed_uploads f
      WHERE f.table_name = 'sales' AND f.record_id = s.id
        AND f.reason IN ('rejected', 'skipped'))
    OR EXISTS (
      SELECT 1 FROM failed_uploads f
      WHERE f.table_name = 'sale_lines' AND f.reason IN ('rejected', 'skipped')
        AND CASE WHEN json_valid(f.payload)
              THEN json_extract(f.payload, '$.sale_id') END = s.id))
  ORDER BY s.id`;

const mapRejections = (rows: Row[]): SaleRejectionRow[] =>
  rows.map((r) => ({
    saleId: String(r.sale_id),
    rejection:
      r.rejection === "not_accepted" ? "not_accepted" : "part_accepted",
  }));

/** Exact integer from a number or from the text the sync delivers; throws on anything else. */
const big = (v: unknown): bigint => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d+$/.test(v.trim()))
    return BigInt(v.trim());
  throw new Error(`not an integer: ${String(v)}`);
};
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function mapSaleList(rows: Row[]): SaleListRow[] {
  const out: SaleListRow[] = [];
  const totals = new Map<string, bigint>();
  const byId = new Map<string, SaleListRow>();
  for (const r of rows) {
    const id = String(r.id);
    let row = byId.get(id);
    if (row === undefined) {
      row = {
        id,
        deviceTime: String(r.device_time),
        paymentMethod: String(r.payment_method),
        lineCount: 0,
        totalPesewas: 0,
      };
      byId.set(id, row);
      totals.set(id, 0n);
      out.push(row);
    }
    if (r.line_id !== null && r.line_id !== undefined) {
      row.lineCount += 1;
      totals.set(id, totals.get(id)! + big(r.quantity) * big(r.price));
    }
  }
  for (const row of out) {
    const total = totals.get(row.id)!;
    row.totalPesewas = total > MAX_SAFE ? null : Number(total);
  }
  return out;
}

function mapSaleDetail(rows: Row[]): SaleDetail | null {
  const first = rows[0];
  if (first === undefined) return null;
  const lines: SaleDetailLine[] = [];
  const sold = new Map<string, bigint>();
  const refunded = new Map<string, bigint>();
  const byId = new Map<string, SaleDetailLine>();
  for (const r of rows) {
    if (r.line_id === null || r.line_id === undefined) continue;
    const lineId = String(r.line_id);
    let line = byId.get(lineId);
    if (line === undefined) {
      line = {
        id: lineId,
        itemId: String(r.item_id),
        itemName: strOrNull(r.item_name),
        unit: strOrNull(r.item_unit),
        quantity: Number(big(r.quantity)),
        chargedUnitPrice: Number(big(r.price)),
        refundedQuantity: 0,
        refundableQuantity: 0,
        refunds: [],
      };
      byId.set(lineId, line);
      sold.set(lineId, big(r.quantity));
      refunded.set(lineId, 0n);
      lines.push(line);
    }
    if (r.refund_id !== null && r.refund_id !== undefined) {
      const quantity = big(r.refund_quantity);
      refunded.set(lineId, refunded.get(lineId)! + quantity);
      line.refunds.push({
        id: String(r.refund_id),
        quantity: Number(quantity),
        reason: String(r.refund_reason),
        refundMethod: String(r.refund_method),
        deviceTime: String(r.refund_time),
      });
    }
  }
  for (const line of lines) {
    const done = refunded.get(line.id)!;
    const left = sold.get(line.id)! - done;
    line.refundedQuantity = Number(done);
    line.refundableQuantity = Number(left < 0n ? 0n : left);
  }
  return {
    id: String(first.id),
    shiftId: String(first.shift_id),
    deviceTime: String(first.device_time),
    paymentMethod: String(first.payment_method),
    lines,
  };
}

/** A watch whose rows are mapped as a whole; a failed read or map goes to `onError`. */
function watchMapped<T>(
  db: LocalDatabase,
  sql: string,
  params: unknown[],
  map: (rows: Row[]) => T,
  cb: (value: T) => void,
  onError?: (e: Error) => void,
): () => void {
  const controller = new AbortController();
  const report = (e: unknown) => {
    if (controller.signal.aborted) return;
    onError?.(e instanceof Error ? e : new Error(String(e)));
  };
  try {
    db.watch(
      sql,
      params,
      {
        onResult: (rows) => {
          if (controller.signal.aborted) return;
          let value: T;
          try {
            value = map(rows);
          } catch (e) {
            report(e);
            return;
          }
          cb(value);
        },
        onError: report,
      },
      { signal: controller.signal },
    );
  } catch (error) {
    controller.abort(); // nothing may be left running
    throw error;
  }
  return () => controller.abort();
}

export interface Submission {
  id: string;
  mode: string;
  itemId: string;
  quantity: number;
  unitCost: number;
  totalPaid: number | null;
  photoPath: string | null;
  buyerId: string;
  capturedAt: string;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  status: string;
  rejectionReason: string | null;
}
const mapSubmission = (r: Row): Submission => ({
  id: String(r.id),
  mode: String(r.mode),
  itemId: String(r.item_id),
  quantity: num(r.quantity),
  unitCost: num(r.unit_cost),
  totalPaid: numOrNull(r.total_paid),
  photoPath: strOrNull(r.photo_path),
  buyerId: String(r.buyer_id),
  capturedAt: String(r.captured_at),
  gpsLatitude: numOrNull(r.gps_latitude),
  gpsLongitude: numOrNull(r.gps_longitude),
  status: String(r.status),
  rejectionReason: strOrNull(r.rejection_reason),
});

/** One row of "My submissions": the submission, its item's name and queue state. */
export interface MySubmissionRow {
  submission: Submission;
  itemName: string | null;
  /** True while a `PUT` of the row waits in the upload queue. */
  queued: boolean;
}

const MY_SUBMISSIONS_SQL = `SELECT s.*, i.name AS item_name
  FROM purchase_submissions s LEFT JOIN items i ON i.id = s.item_id
  WHERE s.buyer_id = ?
  ORDER BY replace(substr(s.captured_at, 1, 19), 'T', ' ') DESC, s.id`;

/** Shared by `shifts.current()` and `shifts.watchCurrent()`: the open row, latest first. */
const CURRENT_SHIFT_SQL = `SELECT id, opened_at, opening_float, closed_at, counted_cash
  FROM shifts WHERE closed_at IS NULL
  ORDER BY replace(substr(opened_at, 1, 19), 'T', ' ') DESC, id
  LIMIT 1`;

const mapFailed = (r: Row): FailedUploadRow => ({
  id: String(r.id),
  tableName: String(r.table_name),
  recordId: String(r.record_id),
  op: String(r.op),
  payload: String(r.payload),
  errorCode: strOrNull(r.error_code),
  errorMessage: strOrNull(r.error_message),
  httpStatus: numOrNull(r.http_status),
  reason: String(r.reason) as FailedUploadRow["reason"],
  failedAt: String(r.failed_at),
});

const mapPhoto = (r: Row): PhotoUploadRow => ({
  id: String(r.id),
  status: String(r.status) as PhotoUploadStatus,
  attempts: num(r.attempts),
  errorCode: strOrNull(r.error_code),
  errorMessage: strOrNull(r.error_message),
  createdAt: String(r.created_at),
});

function watchRows<T>(
  db: LocalDatabase,
  sql: string,
  params: unknown[],
  map: (r: Row) => T,
  cb: (rows: T[]) => void,
  onError?: (e: Error) => void,
): () => void {
  const controller = new AbortController();
  try {
    db.watch(
      sql,
      params,
      {
        onResult: (rows) => {
          if (!controller.signal.aborted) cb(rows.map(map));
        },
        ...(onError ? { onError } : {}),
      },
      { signal: controller.signal },
    );
  } catch (error) {
    controller.abort(); // nothing may be left running
    throw error;
  }
  return () => controller.abort();
}

/** Escapes `%`, `_` and `\` so they match literally in `LIKE ? ESCAPE '\'`. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** An item a Cashier can sell, with the price and stock state the phone holds. */
export interface SellableItem {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  currentPrice: number | null;
  stockState: "ok" | "low" | "out";
}

const SELLABLE_SELECT =
  "SELECT i.id, i.name, i.barcode, i.unit, p.current_price, p.stock_state FROM items i LEFT JOIN item_price_state p ON p.id = i.id WHERE i.active = 1";
const SELLABLE_WATCH_SQL = `${SELLABLE_SELECT} AND i.name LIKE ? ESCAPE '\\' ORDER BY i.name COLLATE NOCASE, i.id`;
const SELLABLE_BARCODE_SQL = `${SELLABLE_SELECT} AND i.barcode = ? ORDER BY i.id LIMIT 1`;

/** Whole, >= 0, safe integer; text only as digits with optional `.` and zeros. */
function strictPrice(v: unknown): number | null {
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+(\.0+)?$/.test(v)) n = Number(v);
  else return null;
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n === 0 ? 0 : n; // never -0
}

const mapSellable = (r: Row): SellableItem => ({
  id: String(r.id),
  name: String(r.name),
  barcode: strOrNull(r.barcode),
  unit: String(r.unit),
  currentPrice: strictPrice(r.current_price),
  stockState:
    r.stock_state === "ok" || r.stock_state === "low" ? r.stock_state : "out",
});

type ValidSubmissionRow = ReturnType<typeof validateSubmission>;

async function insertSubmission(
  tx: LocalTransaction,
  submission: ValidSubmissionRow,
  buyerId: string,
  createdAt: string,
): Promise<void> {
  await tx.execute(
    `INSERT INTO purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at, gps_latitude, gps_longitude, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [
      submission.id,
      submission.mode,
      submission.itemId,
      submission.quantity,
      submission.unitCost,
      submission.totalPaid,
      submission.photoPath,
      buyerId,
      submission.capturedAt,
      submission.gpsLatitude,
      submission.gpsLongitude,
      createdAt,
    ],
  );
}

async function insertPhotoUpload(
  tx: LocalTransaction,
  row: { id: string; localPath: string; storagePath: string; now: string },
): Promise<void> {
  await tx.execute(
    `INSERT INTO photo_uploads (id, local_path, storage_path, status, attempts, error_code, error_message, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, NULL, NULL, ?, ?)`,
    [row.id, row.localPath, row.storagePath, row.now, row.now],
  );
}

export const SYNC_NOW_TIMEOUT_MS = 30000;

export type SyncNowResult =
  | { kind: "done"; pending: number }
  | { kind: "offline" }
  | { kind: "failed" }
  | { kind: "timeout" };

function cloneStatus(s: SyncStatusInfo): SyncStatusInfo {
  return {
    ...s,
    lastSyncedAt: s.lastSyncedAt === null ? null : new Date(s.lastSyncedAt),
  };
}

function sameStatus(a: SyncStatusInfo, b: SyncStatusInfo): boolean {
  return (
    a.connected === b.connected &&
    a.connecting === b.connecting &&
    a.uploading === b.uploading &&
    a.downloading === b.downloading &&
    a.hasUploadError === b.hasUploadError &&
    a.hasDownloadError === b.hasDownloadError &&
    (a.lastSyncedAt?.getTime() ?? null) === (b.lastSyncedAt?.getTime() ?? null)
  );
}

export function createDataLayer(options: DataLayerOptions) {
  const { db, session } = options;
  const now = options.now ?? (() => new Date().toISOString());
  const newId: NewId =
    options.newId ??
    (async () => {
      const rows = await db.getAll<{ id: string }>("SELECT uuid() AS id");
      return rows[0]!.id;
    });

  const connector: UploadConnector = createConnector({
    db,
    session,
    fetch: options.fetch,
    supabaseUrl: options.supabaseUrl,
    supabaseAnonKey: options.supabaseAnonKey,
    powersyncUrl: options.powersyncUrl,
    newId,
    now,
  });

  const photoFiles = options.photoFiles;
  const runner: PhotoRunner | null =
    photoFiles === undefined
      ? null
      : createPhotoRunner({
          db,
          session,
          fetch: options.fetch,
          files: photoFiles,
          supabaseUrl: options.supabaseUrl,
          supabaseAnonKey: options.supabaseAnonKey,
          now,
        });

  /** Called after validation, so a refused write touches nothing. */
  const guardOwner = () => ensureOwner(db, session.userId);

  const getOne = async (sql: string, params: unknown[]) =>
    (await db.getAll(sql, params))[0] ?? null;

  const items = {
    async get(id: string): Promise<Item | null> {
      const row = await getOne("SELECT * FROM items WHERE id = ?", [id]);
      return row ? mapItem(row) : null;
    },
    async findByBarcode(barcode: string): Promise<Item | null> {
      // Exact and case-sensitive on purpose: UPC-A / EAN-13 equivalence is #135.
      const row = await getOne(
        "SELECT * FROM items WHERE barcode = ? ORDER BY id LIMIT 1",
        [barcode],
      );
      return row ? mapItem(row) : null;
    },
    /**
     * Substring match on the name. `%`, `_` and `\` in `text` match literally.
     * SQLite LIKE ignores case for A to Z only.
     */
    async search(
      text: string,
      options: { activeOnly?: boolean; limit?: number } = {},
    ): Promise<Item[]> {
      const params: unknown[] = [`%${escapeLike(text)}%`];
      let sql = "SELECT * FROM items WHERE name LIKE ? ESCAPE '\\'";
      if (options.activeOnly) sql += " AND active = 1";
      sql += " ORDER BY name COLLATE NOCASE, id";
      if (options.limit !== undefined) {
        sql += " LIMIT ?";
        params.push(options.limit);
      }
      const rows = await db.getAll(sql, params);
      return rows.map(mapItem);
    },
    async priceState(itemId: string): Promise<PriceState | null> {
      const row = await getOne("SELECT * FROM item_price_state WHERE id = ?", [
        itemId,
      ]);
      return row
        ? {
            itemId: String(row.id),
            currentPrice: numOrNull(row.current_price),
            stockState: String(row.stock_state),
          }
        : null;
    },
  };

  const sellable = {
    /**
     * Active items with price and stock state, live and local. `search` is trimmed and
     * matches the name (empty means all). Errors keep the previous list.
     */
    watch(search: string, cb: (rows: SellableItem[]) => void): () => void {
      const text = search.trim();
      const pattern = text === "" ? "%" : `%${escapeLike(text)}%`;
      return watchRows(
        db,
        SELLABLE_WATCH_SQL,
        [pattern],
        mapSellable,
        cb,
        () => undefined,
      );
    },
    async findByBarcode(barcode: string): Promise<SellableItem | null> {
      if (barcode.trim() === "") return null;
      const row = await getOne(SELLABLE_BARCODE_SQL, [barcode]);
      return row ? mapSellable(row) : null;
    },
  };

  const shifts = {
    async open(input: {
      id?: string;
      openingFloat: number;
      openedAt?: string;
    }): Promise<string> {
      const id = input.id ?? (await newId());
      const openedAt = input.openedAt ?? now();
      validateOpenShift({
        id,
        cashierId: session.userId,
        openedAt,
        openingFloat: input.openingFloat,
      });
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        const sameId = await tx.getAll("SELECT id FROM shifts WHERE id = ?", [
          id,
        ]);
        if (sameId.length > 0) {
          throw new ValidationError([
            { path: ["id"], message: "shift already exists" },
          ]);
        }
        const open = await tx.getAll(
          "SELECT id FROM shifts WHERE closed_at IS NULL LIMIT 1",
        );
        if (open.length > 0) {
          throw new ValidationError([
            { path: ["shift"], message: "a shift is already open" },
          ]);
        }
        await tx.execute(
          "INSERT INTO shifts (id, opened_at, opening_float, created_at) VALUES (?, ?, ?, ?)",
          [id, openedAt, input.openingFloat, openedAt],
        );
      });
      return id;
    },

    /** A local UPDATE (a queued PATCH); the connector maps it to rpc/close_shift. */
    async close(input: {
      shiftId: string;
      countedCash: number;
      closedAt?: string;
    }): Promise<string> {
      const closedAt = input.closedAt ?? now();
      const existing = (await getOne("SELECT * FROM shifts WHERE id = ?", [
        input.shiftId,
      ])) as Row | null;
      const shift = validateCloseShift({
        id: input.shiftId,
        cashierId: session.userId,
        openedAt: existing ? String(existing.opened_at) : closedAt,
        closedAt,
        openingFloat: existing ? num(existing.opening_float) : 0,
        countedCash: input.countedCash,
      });
      if (existing === null) {
        throw new ValidationError([
          { path: ["shiftId"], message: "shift not found on this phone" },
        ]);
      }
      if (existing.closed_at !== null && existing.closed_at !== undefined) {
        throw new ValidationError([
          { path: ["shiftId"], message: "shift is already closed" },
        ]);
      }
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        // Read again inside the transaction so two closes cannot both pass.
        const fresh = await tx.getAll(
          "SELECT closed_at FROM shifts WHERE id = ?",
          [shift.id],
        );
        if (fresh.length === 0) {
          throw new ValidationError([
            { path: ["shiftId"], message: "shift not found on this phone" },
          ]);
        }
        if (fresh[0]!.closed_at !== null && fresh[0]!.closed_at !== undefined) {
          throw new ValidationError([
            { path: ["shiftId"], message: "shift is already closed" },
          ]);
        }
        await tx.execute(
          "UPDATE shifts SET closed_at = ?, counted_cash = ? WHERE id = ?",
          [closedAt, shift.countedCash ?? input.countedCash, shift.id],
        );
      });
      return shift.id;
    },

    async get(id: string): Promise<Shift | null> {
      const row = await getOne("SELECT * FROM shifts WHERE id = ?", [id]);
      return row ? mapShift(row) : null;
    },

    /** The shift that is open on this phone, if any. */
    async current(): Promise<Shift | null> {
      const row = await getOne(CURRENT_SHIFT_SQL, []);
      return row ? mapShift(row) : null;
    },

    /**
     * Live `current()`: calls `cb` with the open shift (or null), then after every
     * change. Errors go to `onError` and keep the previous value.
     */
    watchCurrent(
      cb: (shift: Shift | null) => void,
      onError?: (e: Error) => void,
    ): () => void {
      const controller = new AbortController();
      const report = (e: unknown) => {
        if (controller.signal.aborted) return;
        onError?.(e instanceof Error ? e : new Error(String(e)));
      };
      try {
        db.watch(
          CURRENT_SHIFT_SQL,
          [],
          {
            onResult: (rows) => {
              if (controller.signal.aborted) return;
              let shift: Shift | null;
              try {
                shift = rows[0] ? mapShift(rows[0]) : null;
              } catch (e) {
                report(e);
                return;
              }
              cb(shift);
            },
            onError: report,
          },
          { signal: controller.signal },
        );
      } catch (error) {
        controller.abort(); // nothing may be left running
        throw error;
      }
      return () => controller.abort();
    },
  };

  async function readSales(where: string, params: unknown[]) {
    const sales = await db.getAll(
      `SELECT * FROM sales ${where} ORDER BY device_time DESC, id`,
      params,
    );
    const result: SaleRecord[] = [];
    for (const s of sales) {
      // LEFT JOIN: a line whose item is not on this phone is returned with item null.
      const lines = await db.getAll(
        `SELECT sale_lines.id AS line_id, sale_lines.sale_id, sale_lines.item_id,
                sale_lines.quantity, sale_lines.charged_unit_price,
                items.id AS i_id, items.name AS i_name, items.barcode AS i_barcode,
                items.unit AS i_unit, items.active AS i_active
         FROM sale_lines LEFT JOIN items ON items.id = sale_lines.item_id
         WHERE sale_lines.sale_id = ? ORDER BY sale_lines.rowid`,
        [s.id],
      );
      result.push({
        id: String(s.id),
        cashierId: String(s.cashier_id),
        shiftId: String(s.shift_id),
        deviceTime: String(s.device_time),
        paymentMethod: String(s.payment_method),
        paymentReference: strOrNull(s.payment_reference),
        createdAt: strOrNull(s.created_at),
        lines: lines.map((l) => ({
          id: String(l.line_id),
          saleId: String(l.sale_id),
          itemId: String(l.item_id),
          quantity: num(l.quantity),
          chargedUnitPrice: num(l.charged_unit_price),
          item:
            l.i_id === null || l.i_id === undefined
              ? null
              : mapItem({
                  id: l.i_id,
                  name: l.i_name,
                  barcode: l.i_barcode,
                  unit: l.i_unit,
                  active: l.i_active,
                }),
        })),
      });
    }
    return result;
  }

  const sales = {
    /** One transaction: the sale, then its lines. Returns the sale id. Idempotent on the sale id. */
    async record(input: SaleInput): Promise<string> {
      const id = input.id ?? (await newId());
      const deviceTime = input.deviceTime ?? now();
      const lines = [];
      for (const line of input.lines ?? []) {
        lines.push({ ...line, id: line.id ?? (await newId()) });
      }
      const sale = validateSale({
        id,
        shiftId: input.shiftId,
        paymentMethod: input.paymentMethod,
        paymentReference: input.paymentReference,
        deviceTime,
        lines,
      });
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        // A second PUT for a sale the server has is a permanent 23505, so a repeat writes nothing.
        const existing = await tx.getAll("SELECT id FROM sales WHERE id = ?", [
          sale.id,
        ]);
        if (existing.length > 0) return;
        await tx.execute(
          `INSERT INTO sales (id, cashier_id, shift_id, device_time, payment_method, payment_reference, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            sale.id,
            session.userId,
            sale.shiftId,
            sale.deviceTime,
            sale.paymentMethod,
            sale.paymentReference ?? null,
            deviceTime,
          ],
        );
        for (const line of sale.lines) {
          await tx.execute(
            `INSERT INTO sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
             VALUES (?, ?, ?, ?, ?)`,
            [
              line.id,
              sale.id,
              line.itemId,
              line.quantity,
              line.chargedUnitPrice,
            ],
          );
        }
      });
      return sale.id;
    },
    async get(id: string): Promise<SaleRecord | null> {
      return (await readSales("WHERE id = ?", [id]))[0] ?? null;
    },
    async list(): Promise<SaleRecord[]> {
      return readSales("", []);
    },
    async listForShift(shiftId: string): Promise<SaleRecord[]> {
      return readSales("WHERE shift_id = ?", [shiftId]);
    },
    /** Live sales of one shift of the signed-in user, newest first. */
    watchForShift(
      shiftId: string,
      cb: (rows: SaleListRow[]) => void,
      onError?: (e: Error) => void,
    ): () => void {
      return watchMapped(
        db,
        SALES_FOR_SHIFT_SQL,
        [shiftId, session.userId],
        mapSaleList,
        cb,
        onError,
      );
    },
    /** Live: the sales of one shift that the server did not (fully) accept. Others are absent. */
    watchRejectedForShift(
      shiftId: string,
      cb: (rows: SaleRejectionRow[]) => void,
      onError?: (e: Error) => void,
    ): () => void {
      return watchMapped(
        db,
        REJECTED_SALES_SQL("s.shift_id = ?"),
        [shiftId, session.userId],
        mapRejections,
        cb,
        onError,
      );
    },
    /** Live: how the server treated one sale; null when nothing was rejected. */
    watchRejection(
      saleId: string,
      cb: (rejection: SaleRejection | null) => void,
      onError?: (e: Error) => void,
    ): () => void {
      return watchMapped(
        db,
        REJECTED_SALES_SQL("s.id = ?"),
        [saleId, session.userId],
        (rows) => mapRejections(rows)[0]?.rejection ?? null,
        cb,
        onError,
      );
    },
    /** Live detail of one sale of the signed-in user, with refunded quantities; null if none. */
    watchDetail(
      saleId: string,
      cb: (sale: SaleDetail | null) => void,
      onError?: (e: Error) => void,
    ): () => void {
      return watchMapped(
        db,
        SALE_DETAIL_SQL,
        [saleId, session.userId],
        mapSaleDetail,
        cb,
        onError,
      );
    },
  };

  const refunds = {
    /** `recordMany([input])`, returning its one id. */
    async record(input: RefundInput): Promise<string> {
      return (await refunds.recordMany([input]))[0]!;
    },
    /**
     * One transaction for all inputs; any refusal rolls back every row. Idempotent on the
     * refund id. The refundable quantity is counted from the local rows, unsent ones included.
     */
    async recordMany(inputs: RefundInput[]): Promise<string[]> {
      const prepared = [];
      for (const input of inputs ?? []) {
        prepared.push({
          id: input.id ?? (await newId()),
          saleLineId: input.saleLineId,
          quantity: input.quantity,
          reason: input.reason,
          refundMethod: input.refundMethod,
          deviceTime: input.deviceTime ?? now(),
        });
      }
      const valid = validateRefunds(prepared);
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        for (const refund of valid) {
          const existing = await tx.getAll(
            "SELECT id FROM refunds WHERE id = ?",
            [refund.id],
          );
          if (existing.length > 0) continue;
          const line = await tx.getAll(
            `SELECT sl.quantity AS quantity FROM sale_lines sl
             JOIN sales s ON s.id = sl.sale_id
             WHERE sl.id = ? AND s.cashier_id = ?`,
            [refund.saleLineId, session.userId],
          );
          if (line.length === 0) {
            throw new ValidationError([
              {
                path: ["saleLineId"],
                message: "sale line not found on this phone",
              },
            ]);
          }
          const done = await tx.getAll(
            "SELECT quantity FROM refunds WHERE sale_line_id = ?",
            [refund.saleLineId],
          );
          let left = big(line[0]!.quantity);
          for (const r of done) left -= big(r.quantity);
          if (BigInt(refund.quantity) > left) {
            throw new ValidationError([
              {
                path: ["quantity"],
                message: "refund exceeds the quantity still refundable",
              },
            ]);
          }
          await tx.execute(
            `INSERT INTO refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              refund.id,
              refund.saleLineId,
              refund.quantity,
              refund.reason,
              refund.refundMethod,
              session.userId,
              refund.deviceTime,
              refund.deviceTime,
            ],
          );
        }
      });
      return valid.map((r) => r.id);
    },
    async get(id: string): Promise<Refund | null> {
      const row = await getOne("SELECT * FROM refunds WHERE id = ?", [id]);
      return row ? mapRefund(row) : null;
    },
    async listForSaleLine(saleLineId: string): Promise<Refund[]> {
      const rows = await db.getAll(
        "SELECT * FROM refunds WHERE sale_line_id = ?",
        [saleLineId],
      );
      return rows.map(mapRefund);
    },
  };

  const submissions = {
    /**
     * With `newItem` the item is written first, then the submission, in one
     * transaction. Returns the submission id.
     */
    async record(input: SubmissionInput): Promise<string> {
      const id = input.id ?? (await newId());
      const capturedAt = input.capturedAt ?? now();
      let newItem: ReturnType<typeof validateNewItem> | null = null;
      let itemId = input.itemId;
      if (input.newItem !== undefined) {
        const itemInput: NewItemInput = input.newItem;
        newItem = validateNewItem(itemInput, itemInput.id ?? (await newId()));
        itemId = newItem.id;
      }
      const submission = validateSubmission({
        id,
        mode: input.mode,
        itemId: itemId as string,
        quantity: input.quantity,
        unitCost: input.unitCost,
        totalPaid: input.totalPaid,
        photoPath: input.photoPath,
        capturedAt,
        gpsLatitude: input.gpsLatitude,
        gpsLongitude: input.gpsLongitude,
      });
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        if (newItem !== null) {
          await tx.execute(
            "INSERT INTO items (id, name, barcode, unit, active) VALUES (?, ?, ?, ?, 1)",
            [newItem.id, newItem.name, newItem.barcode, newItem.unit],
          );
        }
        await insertSubmission(tx, submission, session.userId, capturedAt);
      });
      return submission.id;
    },
    /**
     * A Makola submission and its photo queue row in ONE local transaction. The
     * submission is held back from upload until its photo is on the server (the gate in
     * the connector). Returns the submission id and nudges the upload runner.
     */
    async recordMakola(input: MakolaInput): Promise<string> {
      if (photoFiles === undefined) {
        throw new Error("recordMakola needs DataLayerOptions.photoFiles");
      }
      const id = input.id ?? (await newId());
      const storagePath = `${session.userId}/${id}.jpg`;
      const photo = input.photo as MakolaInput["photo"] | null | undefined;
      const issues: ValidationIssue[] = [];
      if (photo === null || photo === undefined) {
        issues.push({ path: ["photo"], message: "required for makola" });
      } else if (
        typeof photo.path !== "string" ||
        photo.path.trim() === "" ||
        !photo.path.startsWith("file://")
      ) {
        issues.push({
          path: ["photo", "path"],
          message: "must be a file:// URI",
        });
      }
      const gps = photo?.gps ?? null;
      const safeQuantity =
        Number.isSafeInteger(input.quantity) && input.quantity > 0;
      const safeTotal =
        Number.isSafeInteger(input.totalPaid) && input.totalPaid >= 0;
      // Not computed for a value validateSubmission refuses anyway (BigInt would throw).
      const unitCost =
        safeQuantity && safeTotal
          ? makolaUnitCost(input.totalPaid, input.quantity)
          : 0;
      let submission: ValidSubmissionRow | null = null;
      try {
        submission = validateSubmission({
          id,
          mode: "makola",
          itemId: input.itemId,
          quantity: input.quantity,
          unitCost,
          totalPaid: input.totalPaid,
          photoPath: storagePath,
          capturedAt: photo?.capturedAt as string,
          gpsLatitude: gps === null ? null : gps.latitude,
          gpsLongitude: gps === null ? null : gps.longitude,
        });
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        issues.push(...error.issues);
      }
      if (issues.length > 0 || submission === null || photo == null) {
        throw new ValidationError(issues);
      }
      const refuseUsedFile = async (
        read: LocalTransaction["getAll"],
      ): Promise<void> => {
        const used = await read(
          "SELECT id FROM photo_uploads WHERE local_path = ?",
          [photo.path],
        );
        if (used.length > 0) {
          throw new ValidationError([
            {
              path: ["photo", "path"],
              message: "this photo file already belongs to another submission",
            },
          ]);
        }
      };
      // Checked before anything is written (guardOwner may store the owner), and again
      // inside the transaction against a concurrent call.
      await refuseUsedFile((sql, params) => db.getAll(sql, params));
      await guardOwner();
      const createdAt = now();
      const valid = submission;
      await db.writeTransaction(async (tx) => {
        await refuseUsedFile((sql, params) => tx.getAll(sql, params));
        await insertSubmission(tx, valid, session.userId, createdAt);
        await insertPhotoUpload(tx, {
          id: valid.id,
          localPath: photo.path,
          storagePath,
          now: createdAt,
        });
      });
      runner?.nudge();
      return valid.id;
    },

    /**
     * Retries a submission whose photo failed: a NEW submission (fresh id and storage
     * path) from the stored payload and the same local file. Returns the new id.
     */
    async retryFailedPhoto(failedUploadId: string): Promise<string> {
      if (photoFiles === undefined) {
        throw new Error("retryFailedPhoto needs DataLayerOptions.photoFiles");
      }
      const files = photoFiles;
      const newSubmissionId = await newId();
      await guardOwner();
      const createdAt = now();
      const storagePath = `${session.userId}/${newSubmissionId}.jpg`;
      await db.writeTransaction(async (tx) => {
        const failed = (
          await tx.getAll("SELECT * FROM failed_uploads WHERE id = ?", [
            failedUploadId,
          ])
        )[0];
        if (failed === undefined || failed.reason !== "photo_failed") {
          throw new ValidationError([
            {
              path: ["failedUploadId"],
              message: "not a failed photo upload on this phone",
            },
          ]);
        }
        const old = (
          await tx.getAll("SELECT * FROM photo_uploads WHERE id = ?", [
            failed.record_id,
          ])
        )[0];
        if (old === undefined || !files.exists(String(old.local_path))) {
          throw new PhotoFileMissingError();
        }
        const localPath = String(old.local_path);
        const payload = JSON.parse(String(failed.payload)) as Row;
        const submission = validateSubmission({
          id: newSubmissionId,
          mode: "makola",
          itemId: String(payload.item_id),
          quantity: num(payload.quantity),
          unitCost: num(payload.unit_cost),
          totalPaid: numOrNull(payload.total_paid),
          photoPath: storagePath,
          capturedAt: String(payload.captured_at),
          gpsLatitude: numOrNull(payload.gps_latitude),
          gpsLongitude: numOrNull(payload.gps_longitude),
        });
        await tx.execute("DELETE FROM photo_uploads WHERE id = ?", [old.id]);
        await tx.execute("DELETE FROM failed_uploads WHERE id = ?", [
          failedUploadId,
        ]);
        await insertSubmission(tx, submission, session.userId, createdAt);
        await insertPhotoUpload(tx, {
          id: submission.id,
          localPath,
          storagePath,
          now: createdAt,
        });
      });
      runner?.nudge();
      return newSubmissionId;
    },

    async get(id: string): Promise<Submission | null> {
      const row = await getOne(
        "SELECT * FROM purchase_submissions WHERE id = ?",
        [id],
      );
      return row ? mapSubmission(row) : null;
    },
    async list(): Promise<Submission[]> {
      const rows = await db.getAll(
        "SELECT * FROM purchase_submissions ORDER BY captured_at DESC, id",
      );
      return rows.map(mapSubmission);
    },
    /**
     * The signed-in buyer's submissions (newest `captured_at` first), live and local.
     * Rows and queue are re-read together on any change of either, and a result that is
     * older than the latest read is dropped, so a just-saved row is never `queued: false`.
     */
    watchMine(cb: (rows: MySubmissionRow[]) => void): () => void {
      const userId = session.userId;
      const controller = new AbortController();
      const { signal } = controller;
      let latest = 0;
      let scheduled = false;
      const refresh = async (): Promise<void> => {
        const run = ++latest;
        try {
          // Rows first, then the queue: a write in between is followed by a new run.
          const rows = await db.getAll(MY_SUBMISSIONS_SQL, [userId]);
          const queued = new Set(await db.getQueuedIds("purchase_submissions"));
          if (signal.aborted || run !== latest) return;
          cb(
            rows.map((r) => ({
              submission: mapSubmission(r),
              itemName: r.item_name == null ? null : String(r.item_name),
              queued: queued.has(String(r.id)),
            })),
          );
        } catch {
          // a rejected read: the previous value stays
        }
      };
      // Triggers of one tick (a save fires the table and the queue watch) share a read.
      const trigger = (): void => {
        if (scheduled || signal.aborted) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (!signal.aborted) void refresh();
        });
      };
      try {
        db.watch(
          "SELECT (SELECT count(*) FROM purchase_submissions) AS s, (SELECT count(*) FROM items) AS i",
          [],
          { onResult: trigger },
          { signal },
        );
        db.watchPendingCount(trigger, { signal });
      } catch (error) {
        controller.abort();
        throw error;
      }
      return () => controller.abort();
    },
  };

  const failedUploads = {
    async list(): Promise<FailedUploadRow[]> {
      const rows = await db.getAll(
        "SELECT * FROM failed_uploads ORDER BY failed_at, rowid",
      );
      return rows.map(mapFailed);
    },
    watch(cb: (rows: FailedUploadRow[]) => void): () => void {
      return watchRows(
        db,
        "SELECT * FROM failed_uploads ORDER BY failed_at, rowid",
        [],
        mapFailed,
        cb,
      );
    },
    /**
     * Deletes one row once the user has seen it. A `photo_failed` row also deletes the
     * photo file and its queue row.
     */
    async dismiss(id: string): Promise<void> {
      const row = await getOne("SELECT * FROM failed_uploads WHERE id = ?", [
        id,
      ]);
      if (row === null || row.reason !== "photo_failed") {
        await db.execute("DELETE FROM failed_uploads WHERE id = ?", [id]);
        return;
      }
      const photoRow = await getOne(
        "SELECT local_path FROM photo_uploads WHERE id = ?",
        [row.record_id],
      );
      await db.writeTransaction(async (tx) => {
        await tx.execute("DELETE FROM photo_uploads WHERE id = ?", [
          row.record_id,
        ]);
        await tx.execute("DELETE FROM failed_uploads WHERE id = ?", [id]);
      });
      if (photoRow !== null) photoFiles?.delete(String(photoRow.local_path));
    },
  };

  const photoUploads = {
    /** Rows of the photo queue, oldest first; calls back now and after each change. */
    watch(cb: (rows: PhotoUploadRow[]) => void): () => void {
      return watchRows(
        db,
        "SELECT * FROM photo_uploads ORDER BY created_at, id",
        [],
        mapPhoto,
        cb,
      );
    },
  };

  /** Counted queue entries: table to the ops of that table whose time is read. */
  const OLDEST_TABLES: Record<string, readonly string[]> = {
    sales: ["PUT"],
    sale_lines: ["PUT"],
    refunds: ["PUT"],
    purchase_submissions: ["PUT"],
    shifts: ["PUT", "PATCH"],
  };
  /** One statement per table; the ids travel as one JSON parameter. */
  const OLDEST_SQL: Record<string, string> = {
    sales:
      "SELECT id, device_time AS t FROM sales WHERE id IN (SELECT value FROM json_each(?))",
    sale_lines:
      "SELECT l.id AS id, s.device_time AS t FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE l.id IN (SELECT value FROM json_each(?))",
    refunds:
      "SELECT id, device_time AS t FROM refunds WHERE id IN (SELECT value FROM json_each(?))",
    purchase_submissions:
      "SELECT id, created_at AS t FROM purchase_submissions WHERE id IN (SELECT value FROM json_each(?))",
    shifts:
      "SELECT id, opened_at AS opened, closed_at AS closed FROM shifts WHERE id IN (SELECT value FROM json_each(?))",
  };

  /** Epoch ms of the oldest counted queued row, or null. */
  async function readOldestQueued(): Promise<number | null> {
    const entries = await db.getQueueEntries();
    const wanted = new Map<string, Map<string, Set<string>>>();
    for (const e of entries) {
      if (!OLDEST_TABLES[e.table]?.includes(e.op)) continue;
      let ids = wanted.get(e.table);
      if (ids === undefined) wanted.set(e.table, (ids = new Map()));
      const ops = ids.get(e.id) ?? new Set<string>();
      ops.add(e.op);
      ids.set(e.id, ops);
    }
    const reads = [...wanted].map(async ([table, ids]) => {
      const rows = await db.getAll(OLDEST_SQL[table] as string, [
        JSON.stringify([...ids.keys()]),
      ]);
      const times: unknown[] = [];
      for (const r of rows) {
        const ops = ids.get(String(r.id));
        if (ops === undefined) continue;
        if (table === "shifts") {
          if (ops.has("PUT")) times.push(r.opened);
          if (ops.has("PATCH")) times.push(r.closed);
        } else {
          times.push(r.t);
        }
      }
      return times;
    });
    let oldest: number | null = null;
    for (const times of await Promise.all(reads)) {
      for (const t of times) {
        const ms = parseTimestamp(t);
        if (ms !== null && (oldest === null || ms < oldest)) oldest = ms;
      }
    }
    return oldest;
  }

  async function pendingCount(): Promise<number> {
    return (await db.getUploadQueueStats()).count;
  }

  let syncInflight: Promise<SyncNowResult> | null = null;

  function runSyncNow(): Promise<SyncNowResult> {
    try {
      if (!db.status().connected) return Promise.resolve({ kind: "offline" });
    } catch {
      return Promise.resolve({ kind: "failed" });
    }
    return new Promise<SyncNowResult>((resolve) => {
      let finished = false;
      let off: (() => void) | null = null;
      let connectReturned = false;
      let before: Date | null = null;
      let latest: SyncStatusInfo | null = null;
      const timer = setTimeout(
        () => finish({ kind: "timeout" }),
        SYNC_NOW_TIMEOUT_MS,
      );
      function finish(result: SyncNowResult): void {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        off?.();
        off = null;
        resolve(result);
      }
      const evaluate = (s: SyncStatusInfo): void => {
        if (finished || !connectReturned) return;
        const hasError = s.hasUploadError || s.hasDownloadError;
        if (!s.uploading && hasError) {
          finish({ kind: "failed" });
        } else if (!s.connected && !s.connecting) {
          finish({ kind: "failed" });
        } else if (
          s.connected &&
          !s.uploading &&
          !s.downloading &&
          !hasError &&
          s.lastSyncedAt !== null &&
          (before === null || s.lastSyncedAt.getTime() > before.getTime())
        ) {
          pendingCount().then(
            (pending) => finish({ kind: "done", pending }),
            () => finish({ kind: "failed" }),
          );
        }
      };
      void (async () => {
        try {
          await guardOwner();
          if (finished) return;
          before = db.status().lastSyncedAt;
          off = db.onStatusChange((s) => {
            latest = cloneStatus(s);
            evaluate(latest);
          });
          await db.connect(connector);
          if (finished) return;
          connectReturned = true;
          runner?.nudge();
          // Events that arrived while connect ran count as the first ones after it.
          if (latest !== null) evaluate(latest);
        } catch {
          finish({ kind: "failed" });
        }
      })();
    });
  }

  function syncNow(): Promise<SyncNowResult> {
    if (syncInflight !== null) return syncInflight;
    const attempt: Promise<SyncNowResult> = runSyncNow().finally(() => {
      if (syncInflight === attempt) syncInflight = null;
    });
    syncInflight = attempt;
    return attempt;
  }

  return {
    connector,
    items,
    sellable,
    shifts,
    sales,
    refunds,
    submissions,
    failedUploads,
    photoUploads,
    onUploadFailed: connector.onUploadFailed,

    /** The clock that stamps `device_time`; the till compares it with the shift start. */
    now,

    /** A new UUID (SQLite `uuid()` unless `newId` was injected). */
    async newId(): Promise<string> {
      return newId();
    },

    /** Queued rows (a sale with 2 lines counts 3). */
    pendingCount,
    watchPendingCount(cb: (count: number) => void): () => void {
      const controller = new AbortController();
      db.watchPendingCount(
        (count) => {
          if (!controller.signal.aborted) cb(count);
        },
        { signal: controller.signal },
      );
      return () => controller.abort();
    },

    /**
     * Calls back (asynchronously) with the earliest write time of the queued rows (ISO
     * UTC, or null) and after each queue change whose value differs. The time is the
     * phone's own clock reading in the row; see the README.
     */
    watchOldestQueuedAt(cb: (at: string | null) => void): () => void {
      const controller = new AbortController();
      const { signal } = controller;
      let latest = 0;
      let last: string | null | undefined;
      const refresh = async (): Promise<void> => {
        const run = ++latest;
        try {
          const ms = await readOldestQueued();
          if (signal.aborted || run !== latest) return;
          const at = ms === null ? null : new Date(ms).toISOString();
          if (at === last) return;
          last = at;
          cb(at);
        } catch {
          // a rejected read: the previous value stays
        }
      };
      try {
        // Only the change trigger is used; the table and the ids are of no interest.
        db.watchQueuedIds(
          "purchase_submissions",
          () => {
            if (!signal.aborted) void refresh();
          },
          { signal },
        );
      } catch (error) {
        controller.abort();
        throw error;
      }
      return () => controller.abort();
    },

    status(): SyncStatusInfo {
      return cloneStatus(db.status());
    },
    /**
     * Calls `cb` synchronously with the current status, then after each change that
     * gives a status not equal to the last one delivered. Each value is a fresh object.
     */
    watchStatus(cb: (status: SyncStatusInfo) => void): () => void {
      let last = cloneStatus(db.status()); // a throw here leaves nothing registered
      let active = true;
      cb(cloneStatus(last));
      const off = db.onStatusChange(() => {
        if (!active) return;
        let next: SyncStatusInfo;
        try {
          next = cloneStatus(db.status());
        } catch {
          return; // skip the event, never throw into the SDK
        }
        if (sameStatus(last, next)) return;
        last = next;
        cb(cloneStatus(next));
      });
      return () => {
        active = false;
        off();
      };
    },

    /**
     * Reconnects through the connect path (the SDK has no other public trigger) and
     * resolves when that sync finished, failed or ran out of time. Never rejects.
     */
    syncNow,

    /** Stores the owner (or throws DifferentUserError) and starts syncing. */
    async connect(): Promise<void> {
      await guardOwner();
      await db.connect(connector);
      await runner?.start();
    },

    /**
     * Sign-out. Refuses while records are waiting to upload, unless
     * `discardPending` is set. If the SDK clear rejects, this rejects too.
     */
    async clearLocalData(opts?: { discardPending?: boolean }): Promise<void> {
      if (opts?.discardPending !== true) {
        const pending = await pendingCount();
        if (pending > 0) throw new PendingUploadsError(pending);
      }
      // The runner stops first (it waits for a request in flight and discards its
      // outcome), then the file names are read, then the data goes, then the files.
      await runner?.stop();
      const localPaths = (
        await db.getAll("SELECT local_path FROM photo_uploads")
      ).map((r) => String(r.local_path));
      await db.disconnectAndClear();
      await db.writeTransaction(async (tx) => {
        await tx.execute("DELETE FROM photo_uploads");
        await tx.execute("DELETE FROM failed_uploads");
        await tx.execute("DELETE FROM local_meta");
      });
      for (const path of localPaths) {
        try {
          photoFiles?.delete(path);
        } catch {
          // best effort
        }
      }
    },
  };
}

export type DataLayer = ReturnType<typeof createDataLayer>;
