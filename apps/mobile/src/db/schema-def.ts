/**
 * The local database schema as plain data (no SDK import), so tests can read it.
 * It must equal the Sync Streams in powersync/sync-config.yaml: the synced tables
 * carry exactly the columns the streams select. PowerSync adds `id` (text) to every
 * table itself, so `id` is never declared here.
 */
export type ColumnKind = "text" | "integer" | "real";

export interface TableDef {
  columns: Readonly<Record<string, ColumnKind>>;
  /** Local-only tables are never synced and never queued for upload. */
  localOnly?: boolean;
  /** Index name to the columns it covers. */
  indexes?: Readonly<Record<string, readonly string[]>>;
}

export const SCHEMA_DEF = {
  items: {
    columns: {
      name: "text",
      barcode: "text",
      unit: "text",
      active: "integer",
    },
    indexes: { barcode: ["barcode"], name: ["name"] },
  },
  item_price_state: {
    columns: { current_price: "integer", stock_state: "text" },
  },
  shifts: {
    columns: {
      opened_at: "text",
      opening_float: "integer",
      closed_at: "text",
      counted_cash: "integer",
      created_at: "text",
    },
  },
  sales: {
    columns: {
      cashier_id: "text",
      shift_id: "text",
      device_time: "text",
      payment_method: "text",
      payment_reference: "text",
      created_at: "text",
    },
  },
  sale_lines: {
    columns: {
      sale_id: "text",
      item_id: "text",
      quantity: "integer",
      charged_unit_price: "integer",
    },
    indexes: { sale: ["sale_id"] },
  },
  refunds: {
    columns: {
      sale_line_id: "text",
      quantity: "integer",
      reason: "text",
      refund_method: "text",
      cashier_id: "text",
      device_time: "text",
      created_at: "text",
    },
  },
  purchase_submissions: {
    columns: {
      mode: "text",
      item_id: "text",
      quantity: "integer",
      unit_cost: "integer",
      total_paid: "integer",
      photo_path: "text",
      buyer_id: "text",
      captured_at: "text",
      gps_latitude: "real",
      gps_longitude: "real",
      status: "text",
      rejection_reason: "text",
      created_at: "text",
    },
  },
  failed_uploads: {
    localOnly: true,
    columns: {
      table_name: "text",
      record_id: "text",
      op: "text",
      payload: "text",
      error_code: "text",
      error_message: "text",
      http_status: "integer",
      reason: "text",
      failed_at: "text",
    },
  },
  photo_uploads: {
    localOnly: true,
    columns: {
      local_path: "text",
      storage_path: "text",
      status: "text",
      attempts: "integer",
      error_code: "text",
      error_message: "text",
      created_at: "text",
      updated_at: "text",
    },
  },
  local_meta: {
    localOnly: true,
    columns: { value: "text" },
  },
} as const satisfies Record<string, TableDef>;

export type TableName = keyof typeof SCHEMA_DEF;
export const TABLE_NAMES = Object.keys(SCHEMA_DEF) as TableName[];
