import {
  classifyResponse,
  isAuthFailure,
  parseBody,
  type RequestKind,
} from "./classify";
import { TransientUploadError } from "./errors";
import { readOwner } from "./ownership";
import type {
  AuthSession,
  Connector,
  FetchLike,
  LocalDatabase,
  NewId,
  UploadEntry,
  UploadTransaction,
} from "./types";

export interface FailedUploadRow {
  id: string;
  tableName: string;
  recordId: string;
  op: string;
  payload: string;
  errorCode: string | null;
  errorMessage: string | null;
  httpStatus: number | null;
  reason: "rejected" | "skipped" | "not_allowed" | "photo_failed";
  failedAt: string;
}

export interface ConnectorOptions {
  db: LocalDatabase;
  session: AuthSession;
  fetch: FetchLike;
  supabaseUrl: string;
  supabaseAnonKey: string;
  powersyncUrl: string;
  newId: NewId;
  now: () => string;
}

/** Columns sent per table (anything else fails 42501 on the server). */
const PLAIN_COLUMNS: Record<string, readonly string[]> = {
  sales: [
    "cashier_id",
    "shift_id",
    "device_time",
    "payment_method",
    "payment_reference",
  ],
  sale_lines: ["sale_id", "item_id", "quantity", "charged_unit_price"],
  refunds: [
    "sale_line_id",
    "quantity",
    "reason",
    "refund_method",
    "cashier_id",
    "device_time",
  ],
  purchase_submissions: [
    "mode",
    "item_id",
    "quantity",
    "unit_cost",
    "total_paid",
    "photo_path",
    "buyer_id",
    "captured_at",
    "gps_latitude",
    "gps_longitude",
  ],
  items: ["name", "barcode", "unit"],
  shifts: ["opened_at", "opening_float"],
};

const NUMERIC_COLUMNS = new Set([
  "quantity",
  "charged_unit_price",
  "unit_cost",
  "total_paid",
  "gps_latitude",
  "gps_longitude",
  "opening_float",
  "counted_cash",
]);

interface Request {
  kind: RequestKind;
  path: string;
  prefer: string;
  body: Record<string, unknown>;
}

type Plan =
  | { type: "request"; request: Request }
  | { type: "not_allowed"; message: string };

type Outcome =
  | { type: "ok" }
  | {
      type: "permanent";
      reason: "rejected" | "not_allowed" | "photo_failed";
      code: string | null;
      message: string;
      status: number | null;
    };

function pickColumns(
  columns: readonly string[],
  opData: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const column of columns) {
    const value = opData[column];
    // Null optional columns are omitted, never sent as "".
    if (value === null || value === undefined) continue;
    body[column] = NUMERIC_COLUMNS.has(column) ? Number(value) : value;
  }
  return body;
}

function isTrue(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

export interface UploadConnector extends Connector {
  onUploadFailed(listener: (rows: FailedUploadRow[]) => void): () => void;
}

/**
 * Uploads the PowerSync queue to Supabase PostgREST with the signed-in user's own
 * token, one local transaction at a time and in order. Throwing means "retry later".
 */
export function createConnector(options: ConnectorOptions): UploadConnector {
  const { db, session, supabaseUrl, supabaseAnonKey, powersyncUrl } = options;
  const listeners = new Set<(rows: FailedUploadRow[]) => void>();

  function plan(entry: UploadEntry): Plan {
    const data = entry.opData ?? {};
    if (entry.op === "PUT") {
      if (entry.table === "items") {
        return {
          type: "request",
          request: {
            kind: "insert",
            path: "/rest/v1/items?on_conflict=id",
            prefer: "resolution=ignore-duplicates,return=minimal",
            body: {
              id: entry.id,
              ...pickColumns(PLAIN_COLUMNS.items!, data),
              active: isTrue(data.active),
              created_by: session.userId,
              reorder_threshold: 0,
              target_stock: 0,
            },
          },
        };
      }
      if (entry.table === "shifts") {
        // A plain insert: a Cashier has no select on shifts, so a conflict target is 403.
        return {
          type: "request",
          request: {
            kind: "shift_insert",
            path: "/rest/v1/shifts",
            prefer: "return=minimal",
            body: { id: entry.id, ...pickColumns(PLAIN_COLUMNS.shifts!, data) },
          },
        };
      }
      const columns = PLAIN_COLUMNS[entry.table];
      if (columns !== undefined) {
        return {
          type: "request",
          request: {
            kind: "insert",
            path: `/rest/v1/${entry.table}?on_conflict=id`,
            prefer: "resolution=ignore-duplicates,return=minimal",
            body: { id: entry.id, ...pickColumns(columns, data) },
          },
        };
      }
    }
    if (entry.op === "PATCH" && entry.table === "shifts") {
      const keys = Object.keys(data);
      const countedCash = data.counted_cash;
      if (
        keys.every((k) => k === "counted_cash" || k === "closed_at") &&
        countedCash !== null &&
        countedCash !== undefined &&
        Number.isFinite(Number(countedCash))
      ) {
        // closed_at is not sent: the server sets it.
        return {
          type: "request",
          request: {
            kind: "close_shift",
            path: "/rest/v1/rpc/close_shift",
            prefer: "return=minimal",
            body: { shift_id: entry.id, counted_cash: Number(countedCash) },
          },
        };
      }
    }
    return {
      type: "not_allowed",
      message: `${entry.op} on ${entry.table} is not an allowed upload`,
    };
  }

  async function send(request: Request): Promise<Outcome> {
    let refreshed = false;
    for (;;) {
      const token = await session.getAccessToken();
      // A fetch that throws (network down, timeout) propagates: retry later.
      const response = await options.fetch(`${supabaseUrl}${request.path}`, {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Prefer: request.prefer,
        },
        body: JSON.stringify(request.body),
      });
      const text = await response.text();
      const body = parseBody(text);
      if (isAuthFailure(response.status, body?.code)) {
        if (!refreshed) {
          refreshed = true;
          await session.refresh();
          continue;
        }
        // Never move a record aside for an auth failure.
        throw new TransientUploadError("authentication failed after refresh");
      }
      const verdict = classifyResponse(request.kind, response.status, text);
      if (verdict === "success") return { type: "ok" };
      const message = body?.message ?? `HTTP ${response.status}`;
      if (verdict === "transient") {
        throw new TransientUploadError(
          `${request.path}: ${body?.code ?? ""} ${message}`.trim(),
        );
      }
      return {
        type: "permanent",
        reason: "rejected",
        code: body?.code ?? null,
        message,
        status: response.status,
      };
    }
  }

  /**
   * The Makola gate: a `PUT` on purchase_submissions with a `photo_path` goes out only
   * once its photo is on the server. Returns null to send, throws to wait, or returns a
   * permanent outcome to move the entry aside.
   */
  async function gate(
    database: LocalDatabase,
    entry: UploadEntry,
  ): Promise<Outcome | null> {
    if (entry.op !== "PUT" || entry.table !== "purchase_submissions") {
      return null;
    }
    const photoPath = entry.opData?.photo_path;
    if (photoPath === null || photoPath === undefined) return null;
    const rows = await database.getAll(
      "SELECT status, storage_path, error_code, error_message FROM photo_uploads WHERE id = ?",
      [entry.id],
    );
    const photo = rows[0];
    if (photo === undefined || photo.storage_path !== photoPath) {
      return {
        type: "permanent",
        reason: "photo_failed",
        code: "photo_missing",
        message:
          photo === undefined
            ? "No photo upload is recorded for this submission"
            : "The photo upload is for a different path than the submission",
        status: null,
      };
    }
    if (photo.status === "uploaded") return null;
    if (photo.status === "failed") {
      return {
        type: "permanent",
        reason: "photo_failed",
        code: photo.error_code === null ? null : String(photo.error_code),
        message:
          photo.error_message === null
            ? "The photo upload failed"
            : String(photo.error_message),
        status: null,
      };
    }
    // pending or uploading: nothing completed, the SDK calls uploadData again.
    throw new TransientUploadError("waiting for the photo to upload");
  }

  async function moveAside(
    transaction: UploadTransaction,
    failedIndex: number,
    outcome: Extract<Outcome, { type: "permanent" }>,
  ): Promise<void> {
    const failedAt = options.now();
    const rows: FailedUploadRow[] = [];
    transaction.crud.forEach((entry, index) => {
      if (index < failedIndex) return;
      const rejected = index === failedIndex;
      rows.push({
        id: "",
        tableName: entry.table,
        recordId: entry.id,
        op: entry.op,
        payload: JSON.stringify(entry.opData ?? {}),
        errorCode: rejected
          ? outcome.reason === "not_allowed"
            ? "not_allowed"
            : outcome.code
          : null,
        errorMessage: rejected
          ? outcome.message
          : "not sent: an earlier record of the same transaction was rejected",
        httpStatus: rejected ? outcome.status : null,
        reason: rejected ? outcome.reason : "skipped",
        failedAt,
      });
    });
    for (const row of rows) row.id = await options.newId();
    // (a) record everything, (b) complete so the queue moves on, (c) notify.
    await db.writeTransaction(async (tx) => {
      for (const row of rows) {
        await tx.execute(
          `INSERT INTO failed_uploads (id, table_name, record_id, op, payload, error_code, error_message, http_status, reason, failed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.tableName,
            row.recordId,
            row.op,
            row.payload,
            row.errorCode,
            row.errorMessage,
            row.httpStatus,
            row.reason,
            row.failedAt,
          ],
        );
      }
    });
    await transaction.complete();
    for (const listener of [...listeners]) listener(rows);
  }

  return {
    async fetchCredentials() {
      return { endpoint: powersyncUrl, token: await session.getAccessToken() };
    },

    async uploadData(database: LocalDatabase) {
      for (;;) {
        const transaction = await database.getNextCrudTransaction();
        if (transaction === null) return;

        // Never upload another user's queue with this user's token.
        const owner = await readOwner(database);
        if (owner !== session.userId) {
          throw new Error(
            "The upload queue belongs to another user; it was not uploaded",
          );
        }

        let rejected = false;
        for (let i = 0; i < transaction.crud.length; i++) {
          const entry = transaction.crud[i]!;
          const planned = plan(entry);
          const outcome: Outcome =
            planned.type === "not_allowed"
              ? {
                  type: "permanent",
                  reason: "not_allowed",
                  code: null,
                  message: planned.message,
                  status: null,
                }
              : ((await gate(database, entry)) ??
                (await send(planned.request)));
          if (outcome.type === "permanent") {
            await moveAside(transaction, i, outcome);
            rejected = true;
            break;
          }
        }
        if (!rejected) await transaction.complete();
      }
    },

    onUploadFailed(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
