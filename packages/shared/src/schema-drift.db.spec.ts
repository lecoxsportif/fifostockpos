import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  BatchStatusSchema,
  InventoryBatchSchema,
  ItemSchema,
  PaymentMethodSchema,
  PurchaseModeSchema,
  PurchaseSubmissionSchema,
  RefundSchema,
  RoleSchema,
  SaleLineSchema,
  SaleSchema,
  ShiftSchema,
  SubmissionStatusSchema,
} from "./index";
import {
  findDrift,
  type DbColumn,
  type DbEnums,
  type EnumMapping,
  type Exception,
  type TableMapping,
} from "./schema-drift";

// Run with `pnpm test:schema`. Reads the live local database (`supabase start`) and compares
// it with the shared zod schemas. Not part of `pnpm test` (the file name is not *.test.ts).
// Issue #55.

const DB_CONTAINER = process.env.DB_CONTAINER ?? "supabase_db_fifostockpos";

/** One row per table that has a shared schema */
const mappings: TableMapping[] = [
  { table: "items", schemaName: "Item", schema: ItemSchema },
  {
    table: "purchase_submissions",
    schemaName: "PurchaseSubmission",
    schema: PurchaseSubmissionSchema,
  },
  {
    table: "inventory_batches",
    schemaName: "InventoryBatch",
    schema: InventoryBatchSchema,
  },
  {
    table: "sales",
    schemaName: "Sale",
    schema: SaleSchema,
    // Sale.lines is checked as the sale_lines table
    arrays: { lines: "sale_lines" },
  },
  { table: "sale_lines", schemaName: "SaleLine", schema: SaleLineSchema },
  {
    table: "refunds",
    schemaName: "Refund",
    schema: RefundSchema,
    renames: { paymentMethod: "refund_method" },
  },
  { table: "shifts", schemaName: "Shift", schema: ShiftSchema },
];

/** Tables with no shared schema yet (reviewed list: a new table must be added here or above) */
const noSchemaYet: Record<string, string> = {
  profiles: "no shared schema; users are managed by the admin-users function",
  flags: "server-side only (oversell and other flags); no client schema yet",
  audit_log: "append-only, written by triggers; read by the web admin only",
  stock_adjustments: "admin entry through the web admin; no shared schema yet",
  sale_line_allocations: "FIFO allocation, written by the database only",
  sale_line_shortfalls: "oversell shortfall, written by the database only",
  refund_allocations: "FIFO refund allocation, written by the database only",
  purchase_photos: "photo integrity record, written by the database only",
  item_price_state: "derived price state, maintained by the database only",
  device_tokens:
    "push tokens of Admin phones, written by register_device_token (#61)",
  low_stock_state: "low-stock push state, maintained by triggers only (#61)",
  push_outbox:
    "push messages, written by triggers and read by an Edge Function (#61)",
  report_email_log:
    "one row per weekly report email attempt, written by the report-email Edge Function (#66)",
};

const enumMappings: EnumMapping[] = [
  { schemaName: "RoleSchema", schema: RoleSchema, pgEnum: "app_role" },
  {
    schemaName: "PaymentMethodSchema",
    schema: PaymentMethodSchema,
    pgEnum: "payment_method",
  },
  {
    schemaName: "PurchaseModeSchema",
    schema: PurchaseModeSchema,
    pgEnum: "purchase_mode",
  },
  {
    schemaName: "SubmissionStatusSchema",
    schema: SubmissionStatusSchema,
    pgEnum: "submission_status",
  },
  {
    schemaName: "BatchStatusSchema",
    schema: BatchStatusSchema,
    pgEnum: "batch_status",
  },
];

const createdAt = (table: string): Exception => ({
  name: `${table}.created_at`,
  side: "database",
  reason:
    "server insert time (default now()); clients send their own device time",
});

const blindCount = (column: string): Exception => ({
  name: `shifts.${column}`,
  side: "database",
  reason:
    "computed by the server at close (blind count): the cashier schema must never have it",
});

/** Reviewed differences. An entry that matches no real difference fails the check. */
const exceptions: Exception[] = [
  {
    name: "items.created_by",
    side: "database",
    reason:
      "set by the server (null for seed and service-key inserts); clients never send it",
  },
  createdAt("items"),
  createdAt("purchase_submissions"),
  createdAt("inventory_batches"),
  createdAt("sales"),
  createdAt("refunds"),
  createdAt("shifts"),
  {
    name: "purchase_submissions.photo_checked_at",
    side: "database",
    reason: "set by the photo integrity check on the server",
  },
  {
    name: "purchase_submissions.gps_latitude",
    side: "both",
    reason:
      "nullable in the table, required in the schema; to be decided in #199",
  },
  {
    name: "purchase_submissions.gps_longitude",
    side: "both",
    reason:
      "nullable in the table, required in the schema; to be decided in #199",
  },
  {
    name: "inventory_batches.source_submission_id",
    side: "both",
    reason:
      "null for future manual batches; InventoryBatch describes a batch from a submission",
  },
  {
    name: "inventory_batches.approved_at",
    side: "both",
    reason:
      "null while a batch is queued and not yet approved; the schema describes an approved one",
  },
  {
    name: "sales.cashier_id",
    side: "database",
    reason:
      "taken from the signed-in user by the server; Sale has no cashierId",
  },
  {
    name: "sales.shift_id",
    side: "database",
    reason: "set when the sale is stored; Sale has no shiftId",
  },
  {
    name: "refunds.cashier_id",
    side: "database",
    reason:
      "taken from the signed-in user by the server; Refund has no cashierId",
  },
  {
    name: "refunds.device_time",
    side: "database",
    reason: "Refund has no deviceTime; the client time is stored with the row",
  },
  blindCount("expected_cash"),
  blindCount("cash_variance"),
  blindCount("card_total"),
  blindCount("mobile_money_total"),
  blindCount("recalculated_at"),
];

const SQL = `
select json_build_object(
  'columns', (
    select coalesce(json_agg(json_build_object(
      'table', c.table_name,
      'column', c.column_name,
      'dataType', c.data_type,
      'udtName', c.udt_name,
      'nullable', c.is_nullable = 'YES')), '[]'::json)
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE'),
  'enums', (
    select coalesce(json_agg(json_build_object('name', ty.typname, 'value', e.enumlabel)), '[]'::json)
    from pg_enum e
    join pg_type ty on ty.oid = e.enumtypid
    join pg_namespace n on n.oid = ty.typnamespace
    where n.nspname = 'public')
)`;

function readCatalog(): { columns: DbColumn[]; enums: DbEnums } {
  let out: string;
  try {
    out = execFileSync(
      "docker",
      [
        "exec",
        DB_CONTAINER,
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-X",
        "-A",
        "-t",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        SQL,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(
      `Cannot read the local database (container ${DB_CONTAINER}). Run \`supabase start\` (Docker must be running) and try again.\n${detail}`,
      { cause: e },
    );
  }
  const parsed = JSON.parse(out) as {
    columns: DbColumn[];
    enums: { name: string; value: string }[];
  };
  const enums: DbEnums = {};
  for (const { name, value } of parsed.enums) (enums[name] ??= []).push(value);
  return { columns: parsed.columns, enums };
}

describe("shared schemas match the local database", () => {
  it("has no unlisted difference in tables, columns, types, nullability or enums", () => {
    const { columns, enums } = readCatalog();
    const problems = findDrift({
      columns,
      enums,
      mappings,
      enumMappings,
      noSchemaYet,
      exceptions,
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
