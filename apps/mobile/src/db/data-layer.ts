import type { PaymentMethod } from "@fifostockpos/shared";
import {
  createConnector,
  type FailedUploadRow,
  type UploadConnector,
} from "./connector";
import { PendingUploadsError, ValidationError } from "./errors";
import { ensureOwner } from "./ownership";
import type {
  AuthSession,
  FetchLike,
  LocalDatabase,
  NewId,
  Row,
  SyncStatusInfo,
} from "./types";
import {
  validateCloseShift,
  validateNewItem,
  validateOpenShift,
  validateRefund,
  validateSale,
  validateSubmission,
  type NewItemInput,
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

function watchRows<T>(
  db: LocalDatabase,
  sql: string,
  params: unknown[],
  map: (r: Row) => T,
  cb: (rows: T[]) => void,
): () => void {
  const controller = new AbortController();
  db.watch(
    sql,
    params,
    {
      onResult: (rows) => {
        if (!controller.signal.aborted) cb(rows.map(map));
      },
    },
    { signal: controller.signal },
  );
  return () => controller.abort();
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
      const escaped = text.replace(/[\\%_]/g, (c) => `\\${c}`);
      const params: unknown[] = [`%${escaped}%`];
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
      const row = await getOne(
        "SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY opened_at DESC LIMIT 1",
        [],
      );
      return row ? mapShift(row) : null;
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
    /** One transaction: the sale, then its lines. Returns the sale id. */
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
  };

  const refunds = {
    async record(input: {
      id?: string;
      saleLineId: string;
      quantity: number;
      reason: string;
      refundMethod: PaymentMethod;
      deviceTime?: string;
    }): Promise<string> {
      const id = input.id ?? (await newId());
      const deviceTime = input.deviceTime ?? now();
      const refund = validateRefund({
        id,
        saleLineId: input.saleLineId,
        quantity: input.quantity,
        reason: input.reason,
        refundMethod: input.refundMethod,
        deviceTime,
      });
      await guardOwner();
      await db.writeTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            refund.id,
            refund.saleLineId,
            refund.quantity,
            refund.reason,
            refund.paymentMethod,
            session.userId,
            refund.deviceTime,
            deviceTime,
          ],
        );
      });
      return refund.id;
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
            session.userId,
            submission.capturedAt,
            submission.gpsLatitude,
            submission.gpsLongitude,
            capturedAt,
          ],
        );
      });
      return submission.id;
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
    /** Deletes one row once the user has seen it. */
    async dismiss(id: string): Promise<void> {
      await db.execute("DELETE FROM failed_uploads WHERE id = ?", [id]);
    },
  };

  async function pendingCount(): Promise<number> {
    return (await db.getUploadQueueStats()).count;
  }

  return {
    connector,
    items,
    shifts,
    sales,
    refunds,
    submissions,
    failedUploads,
    onUploadFailed: connector.onUploadFailed,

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

    status(): SyncStatusInfo {
      return db.status();
    },
    watchStatus(cb: (status: SyncStatusInfo) => void): () => void {
      cb(db.status());
      return db.onStatusChange(cb);
    },

    /** Stores the owner (or throws DifferentUserError) and starts syncing. */
    async connect(): Promise<void> {
      await guardOwner();
      await db.connect(connector);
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
      await db.disconnectAndClear();
      await db.writeTransaction(async (tx) => {
        await tx.execute("DELETE FROM failed_uploads");
        await tx.execute("DELETE FROM local_meta");
      });
    },
  };
}

export type DataLayer = ReturnType<typeof createDataLayer>;
