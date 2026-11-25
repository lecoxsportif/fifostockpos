import { vi } from "vitest";
import { ACCESS_COOKIE } from "../auth/constants";
import {
  accessTokenExpiringIn,
  installFakeSupabase,
  stubSupabaseEnv,
  type Answer,
  type Call,
  type FakeSupabase,
} from "./fake-supabase";
import { store } from "./next-mocks";
import { readTable, type Row } from "./postgrest";
import { POST as actionRoute } from "../../api/admin/approvals/action/route";
import { GET as approvalsRoute } from "../../api/admin/approvals/route";
import { GET as auditRoute } from "../../api/admin/audit/route";
import { GET as auditOneRoute } from "../../api/admin/audit/[id]/route";
import { POST as adjustRoute } from "../../api/admin/batches/adjust/route";
import { POST as mergeRoute } from "../../api/admin/items/merge/route";
import { GET as mergePreviewRoute } from "../../api/admin/items/[id]/merge-preview/route";
import {
  GET as itemOneRoute,
  PATCH as itemPatchRoute,
} from "../../api/admin/items/[id]/route";
import { GET as batchesRoute } from "../../api/admin/items/[id]/batches/route";
import { GET as oldestRoute } from "../../api/admin/items/[id]/batches/oldest/route";
import { GET as itemStockRoute } from "../../api/admin/items/[id]/stock/route";
import { GET as lookupRoute } from "../../api/admin/items/lookup/route";
import {
  GET as itemsRoute,
  POST as itemCreateRoute,
} from "../../api/admin/items/route";
import { GET as cashiersRoute } from "../../api/admin/shifts/cashiers/route";
import { GET as shiftRefundsRoute } from "../../api/admin/shifts/[id]/refunds/route";
import { GET as shiftSalesRoute } from "../../api/admin/shifts/[id]/sales/route";
import { GET as shiftOneRoute } from "../../api/admin/shifts/[id]/route";
import { GET as shiftsRoute } from "../../api/admin/shifts/route";
import {
  GET as usersRoute,
  POST as usersActionRoute,
} from "../../api/admin/users/route";
import { GET as flagRoute } from "../../api/admin/flags/[id]/route";
import { POST as resolveRoute } from "../../api/admin/flags/[id]/resolve/route";
import { GET as flagsRoute } from "../../api/admin/flags/route";
import { POST as photoRoute } from "../../api/admin/photo/route";
import { GET as reportsRoute } from "../../api/admin/reports/route";
import { GET as lowStockRoute } from "../../api/admin/stock/low/route";
import { GET as shoppingRoute } from "../../api/admin/stock/shopping/route";

// A mocked Supabase for the dashboard pages: a small stateful PostgREST and Storage on top of
// the fake of `fake-supabase.ts`, and the app's own `/api/admin/...` route handlers in front of it.
// The pages call `fetch("/api/admin/...")`; the route handlers run for real (the real guard,
// `requireAdmin()`, included) and call the fake Supabase with `fetch`. No network.

export const ADMIN_TOKEN = accessTokenExpiringIn(3600, "admin-1");

export interface RawSubmission {
  id: string;
  mode: "melchior" | "makola";
  quantity: number;
  unit_cost: number;
  total_paid: number | null;
  photo_path: string | null;
  buyer_id: string;
  captured_at: string;
  created_at: string;
  gps_latitude: number | null;
  gps_longitude: number | null;
  status?: string;
  items: {
    id: string;
    name: string;
    unit: string;
    barcode: string | null;
    created_by: string | null;
    creator: { role: string } | null;
    inventory_batches: { count: number }[];
  };
}

export interface RawFlag {
  id: string;
  type: string;
  reference_type: string;
  reference_id: string;
  details: unknown;
  status: "open" | "resolved";
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
}

let counter = 0;
const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
export const newId = () => uuid(++counter);

export function submission(over: Partial<RawSubmission> = {}): RawSubmission {
  const id = over.id ?? newId();
  return {
    id,
    mode: "melchior",
    quantity: 12,
    unit_cost: 1250,
    total_paid: null,
    photo_path: null,
    buyer_id: "3f9a1c2e-1111-4222-8333-444455556666",
    captured_at: "2026-11-16T13:58:00+00:00",
    created_at: "2026-11-16T14:05:00+00:00",
    gps_latitude: 5.6037,
    gps_longitude: -0.187,
    items: {
      id: newId(),
      name: "Tomato Paste",
      unit: "400g tin",
      barcode: "5449000000996",
      created_by: null,
      creator: null,
      inventory_batches: [{ count: 1 }],
    },
    ...over,
  };
}

export function flag(over: Partial<RawFlag> = {}): RawFlag {
  return {
    id: newId(),
    type: "oversell",
    reference_type: "sale_line",
    reference_id: newId(),
    details: { missing_quantity: 3 },
    status: "open",
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
    created_at: "2026-11-16T14:05:00+00:00",
    ...over,
  };
}

/** A row of the view `admin_low_stock`, as PostgREST sends it. */
export interface RawLow {
  id: string;
  name: string;
  unit: string;
  total_stock: number;
  reorder_threshold: number;
}

/** A row of the view `admin_shopping_list`. */
export interface RawShopping {
  id: string;
  name: string;
  unit: string;
  total_stock: number;
  target_stock: number;
  quantity_needed: number;
}

export type RawRow = Record<string, unknown>;

/** The #18 worked example: revenue 1940, cogs 1250, profit 690, margin 35.6. */
export function reportRow(over: RawRow = {}): RawRow {
  return {
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    gross_sales: 2000,
    refunds: 60,
    revenue: 1940,
    revenue_cash: 1200,
    revenue_card: 540,
    revenue_mobile_money: 200,
    cogs: 1250,
    gross_profit: 690,
    margin_percent: 35.6,
    oversold_units: 0,
    // The #60 worked example for the month: 200 + 120 - 100 + 120 = 340 shrinkage.
    shrinkage_damaged: 200,
    shrinkage_missing: 120,
    shrinkage_found: -100,
    shrinkage_other: 120,
    shrinkage: 340,
    profit_after_shrinkage: 350,
    ...over,
  };
}

export function lowRow(over: Partial<RawLow> = {}): RawLow {
  return {
    id: newId(),
    name: "Rice",
    unit: "50kg bag",
    total_stock: 3,
    reorder_threshold: 5,
    ...over,
  };
}

export function shoppingRow(over: Partial<RawShopping> = {}): RawShopping {
  return {
    id: newId(),
    name: "Rice",
    unit: "50kg bag",
    total_stock: 4,
    target_stock: 10,
    quantity_needed: 6,
    ...over,
  };
}

export interface RawUser {
  id: string;
  email: string;
  role: "admin" | "buyer" | "cashier" | null;
  active: boolean;
  created_at: string | null;
}

export function userRow(over: Partial<RawUser> = {}): RawUser {
  const id = over.id ?? newId();
  return {
    id,
    email: `user-${id.slice(0, 8)}@example.test`,
    role: "cashier",
    active: true,
    created_at: "2026-11-01T09:00:00+00:00",
    ...over,
  };
}

/** A row of `items` with its embedded creator, as PostgREST sends it. */
export function itemRow(over: Row = {}): Row {
  return {
    id: newId(),
    name: "Rice",
    barcode: null,
    unit: "50kg bag",
    reorder_threshold: 5,
    target_stock: 10,
    active: true,
    created_by: null,
    creator: null,
    ...over,
  };
}

/** A row of `inventory_batches` with its embedded adjustments. */
export function batchRow(over: Row = {}): Row {
  return {
    id: newId(),
    item_id: "00000000-0000-4000-8000-000000000000",
    cost_price: 400,
    selling_price: 550,
    quantity_purchased: 10,
    quantity_remaining: 4,
    status: "active",
    approved_at: "2026-11-16T14:05:00+00:00",
    stock_adjustments: [],
    ...over,
  };
}

/** A row of the view `admin_shifts`. */
export function shiftRow(over: Row = {}): Row {
  return {
    id: newId(),
    cashier_id: "c0ffee00-0000-4000-8000-000000000001",
    opened_at: "2026-11-16T08:00:00+00:00",
    closed_at: "2026-11-16T17:00:00+00:00",
    opening_float: 5000,
    expected_cash: 20000,
    counted_cash: 20000,
    cash_variance: 0,
    card_total: 3000,
    mobile_money_total: 1000,
    recalculated_at: null,
    ...over,
  };
}

export function auditRow(over: Row = {}): Row {
  return {
    id: newId(),
    actor_id: "a0a0a0a0-0000-4000-8000-000000000001",
    actor_email: "admin@example.test",
    action: "stock_adjusted",
    target_type: "batch",
    target_id: "1a2b3c4d-0000-4000-8000-000000000000",
    target_email: null,
    before: { quantity_remaining: 4 },
    after: { quantity_remaining: 2 },
    created_at: "2026-11-16T14:05:00+00:00",
    ...over,
  };
}

export interface Backend {
  fake: FakeSupabase;
  /** Pending submissions, in any order: the fake sorts them like the request asks */
  submissions: RawSubmission[];
  flags: RawFlag[];
  /** Rows of the views `admin_low_stock` and `admin_shopping_list`, in any order */
  lowStock: RawLow[];
  shopping: RawShopping[];
  /** What the profit report functions answer: `range` totals, the period rows, the items */
  report: { totals: RawRow; chart: RawRow[]; items: RawRow[] };
  /** The record each flag points at, by `<table>:<id>`, as PostgREST would answer it */
  records: Map<string, unknown>;
  /** Rows of the requests the fake answered, newest last */
  rpcCalls: { name: string; body: Record<string, unknown> }[];
  /** URLs signed, one per request */
  signs: string[];
  /** The raw Supabase requests made so far (path and query after `/rest/v1/`) */
  restPaths(): string[];
  /** Runs before the built-in answers; return undefined to fall through */
  override:
    ((call: Call) => Answer | Promise<Answer | undefined> | undefined) | null;
  /** The calls to the app's own endpoints, as `METHOD path` */
  apiCalls: string[];
  /** Rows of the tables and views the item, shift, user and audit pages read, as PostgREST sends them */
  tables: {
    items: Row[];
    inventory_batches: Row[];
    /** Rows of `purchase_submissions` read by `item_id` (the merge preview); the approvals queue uses `submissions` */
    purchase_submissions: Row[];
    admin_shifts: Row[];
    sales: Row[];
    refunds: Row[];
    profiles: Row[];
    admin_audit_log: Row[];
  };
  /** The users the `admin-users` function lists, and the id of the signed-in Admin */
  users: RawUser[];
  selfId: string;
  /** The calls made to the function, newest last (a password is in `body`: tests never print it) */
  functionCalls: { name: string; body: Record<string, unknown> }[];
  /** Writes to tables (`POST`, `PATCH`) and every request that was not a GET */
  writes: { method: string; table: string; body: Record<string, unknown> }[];
  /** Adjustment ids already applied (the function is idempotent on `adjustment_id`) */
  adjustmentIds: Set<string>;
}

function parseRange(params: URLSearchParams) {
  return {
    limit: Number(params.get("limit") ?? "1000"),
    offset: Number(params.get("offset") ?? "0"),
  };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function installBackend(): Backend {
  stubSupabaseEnv();
  const fake = installFakeSupabase();
  store.cookies.set(ACCESS_COOKIE, ADMIN_TOKEN);
  const supabaseFetch = globalThis.fetch;
  const backend: Backend = {
    fake,
    submissions: [],
    flags: [],
    lowStock: [],
    shopping: [],
    report: { totals: reportRow(), chart: [], items: [] },
    records: new Map(),
    rpcCalls: [],
    signs: [],
    restPaths: () =>
      fake.callsTo("rest").map((c) => c.url.split("/rest/v1/")[1] ?? ""),
    override: null,
    apiCalls: [],
    tables: {
      items: [],
      inventory_batches: [],
      purchase_submissions: [],
      admin_shifts: [],
      sales: [],
      refunds: [],
      profiles: [],
      admin_audit_log: [],
    },
    users: [],
    selfId: "00000000-0000-4000-8000-0000000000ad",
    functionCalls: [],
    writes: [],
    adjustmentIds: new Set(),
  };

  /** The override's answer; a promise that resolves to nothing falls through to the built-in answer */
  const overridden = async (call: Call): Promise<Answer | undefined> => {
    const custom = backend.override?.(call);
    return custom === undefined ? undefined : await custom;
  };

  const duplicateBarcode = (barcode: unknown, except: unknown) =>
    typeof barcode === "string" &&
    backend.tables.items.some((r) => r.barcode === barcode && r.id !== except);

  const writeItem = (call: Call, q: URLSearchParams): Answer => {
    const body = (call.body ?? {}) as Row;
    if (call.method === "POST") {
      if (
        duplicateBarcode(body.barcode, body.id) ||
        backend.tables.items.some((r) => r.id === body.id)
      )
        return { status: 409, body: { code: "23505" } };
      const row = itemRow({
        barcode: null,
        ...body,
        created_by: backend.selfId,
        creator: { role: "admin" },
      });
      backend.tables.items.push(row);
      return { status: 201, body: [row] };
    }
    const id = q.get("id")?.slice(3);
    const row = backend.tables.items.find((r) => r.id === id);
    if (!row) return { status: 200, body: [] };
    if (duplicateBarcode(body.barcode, row.id))
      return { status: 409, body: { code: "23505" } };
    Object.assign(row, body);
    return { status: 200, body: [row] };
  };

  /** The rule of #14 after a change: the oldest approved batch with stock is active. */
  const settle = (itemId: unknown) => {
    const batches = backend.tables.inventory_batches
      .filter((b) => b.item_id === itemId)
      .sort((a, b) =>
        String(a.approved_at ?? "￿").localeCompare(
          String(b.approved_at ?? "￿"),
        ),
      );
    let activeSeen = false;
    for (const b of batches) {
      if (b.quantity_remaining === 0) b.status = "depleted";
      else if (b.approved_at !== null && !activeSeen) {
        b.status = "active";
        activeSeen = true;
      } else b.status = "queued";
    }
  };

  const adjustStock = (body: Record<string, unknown>): Answer => {
    const batch = backend.tables.inventory_batches.find(
      (b) => b.id === body.batch_id,
    );
    if (!batch) return { status: 500, body: { code: "P0002" } };
    if (backend.adjustmentIds.has(String(body.adjustment_id)))
      return { status: 200, body: null };
    if (batch.approved_at === null)
      return { status: 500, body: { code: "55000" } };
    const next =
      Number(batch.quantity_remaining) + Number(body.quantity_change);
    if (next < 0 || next > Number(batch.quantity_purchased))
      return { status: 400, body: { code: "23514" } };
    backend.adjustmentIds.add(String(body.adjustment_id));
    batch.quantity_remaining = next;
    (batch.stock_adjustments as Row[]).unshift({
      id: body.adjustment_id,
      quantity_change: body.quantity_change,
      category: body.category,
      reason: body.reason,
      adjusted_by: "1a2b3c4d-0000-4000-8000-000000000000",
      created_at: new Date().toISOString(),
    });
    settle(batch.item_id);
    return { status: 200, body: null };
  };

  /** `admin_merge_items`: the same refusals and moves as the database function. */
  const mergeItems = (body: Record<string, unknown>): Answer => {
    const t = backend.tables;
    const s = t.items.find((r) => r.id === body.p_survivor);
    const d = t.items.find((r) => r.id === body.p_duplicate);
    const refuse = (code: string): Answer => ({ status: 400, body: { code } });
    if (body.p_survivor === body.p_duplicate) return refuse("22023");
    if (!s || !d) return refuse("P0002");
    if (d.merged_into || s.merged_into || s.active === false)
      return refuse("55000");
    let batches = 0;
    let submissions = 0;
    for (const b of t.inventory_batches)
      if (b.item_id === d.id) {
        b.item_id = s.id;
        batches++;
      }
    for (const r of t.purchase_submissions)
      if (r.item_id === d.id) {
        r.item_id = s.id;
        submissions++;
      }
    settle(s.id);
    d.active = false;
    d.merged_into = s.id;
    return {
      status: 200,
      body: {
        survivor_id: s.id,
        duplicate_id: d.id,
        batches_moved: batches,
        submissions_moved: submissions,
      },
    };
  };

  const answerFunction = (call: Call): Answer => {
    const body = (call.body ?? {}) as Record<string, unknown>;
    backend.functionCalls.push({
      name: decodeURIComponent(call.url.split("/functions/v1/")[1] ?? ""),
      body,
    });
    const err = (status: number, code: string): Answer => ({
      status,
      body: { code, message: code },
    });
    const sortedUsers = () =>
      [...backend.users].sort(
        (a, b) => Number(b.active) - Number(a.active) || cmp(a.email, b.email),
      );
    const user = backend.users.find((u) => u.id === body.id);
    const activeAdmins = backend.users.filter(
      (u) => u.role === "admin" && u.active,
    );
    switch (body.action) {
      case "list":
        return {
          status: 200,
          body: { users: sortedUsers().slice(0, 200), self: backend.selfId },
        };
      case "create": {
        const email = String(body.email).trim().toLowerCase();
        if (backend.users.some((u) => u.email === email))
          return err(409, "email_exists");
        if (String(body.password).length < 8) return err(400, "weak_password");
        const made = userRow({
          email,
          role: body.role as RawUser["role"],
        });
        backend.users.push(made);
        return {
          status: 200,
          body: { id: made.id, email: made.email, role: made.role },
        };
      }
      case "reset_password":
        if (!user) return err(404, "not_found");
        if (String(body.password).length < 8) return err(400, "weak_password");
        return { status: 200, body: { id: user.id } };
      case "set_role":
      case "set_active": {
        if (!user) return err(404, "not_found");
        if (user.id === backend.selfId) return err(409, "cannot_modify_self");
        const losesAdmin =
          user.role === "admin" &&
          user.active &&
          activeAdmins.length === 1 &&
          (body.action === "set_role" ? body.role !== "admin" : !body.active);
        if (losesAdmin) return err(409, "last_admin");
        if (body.action === "set_role")
          user.role = body.role as RawUser["role"];
        else user.active = body.active === true;
        return {
          status: 200,
          body: { id: user.id, role: user.role, active: user.active },
        };
      }
    }
    return err(400, "invalid_action");
  };

  const answerRest = (call: Call): Answer => {
    const url = new URL(call.url);
    const table = url.pathname.split("/rest/v1/")[1] ?? "";
    const q = url.searchParams;
    if (table.startsWith("rpc/")) {
      const name = table.slice(4);
      const body = (call.body ?? {}) as Record<string, unknown>;
      backend.rpcCalls.push({ name, body });
      if (name === "approve_submission" || name === "reject_submission")
        backend.submissions = backend.submissions.filter(
          (s) => s.id !== body.submission_id,
        );
      if (name === "resolve_flag") {
        const f = backend.flags.find((x) => x.id === body.flag_id);
        if (f) {
          f.status = "resolved";
          f.resolved_by = "9a8b7c6d-0000-4000-8000-000000000000";
          f.resolved_at = "2026-11-16T15:00:00+00:00";
          f.resolution_note = String(body.note);
        }
      }
      if (name === "adjust_stock") return adjustStock(body);
      if (name === "admin_merge_items") return mergeItems(body);
      if (name === "admin_profit_report")
        return {
          status: 200,
          body:
            body.period === "range"
              ? [backend.report.totals]
              : backend.report.chart,
        };
      if (name === "admin_profit_report_items")
        return { status: 200, body: backend.report.items };
      return { status: 200, body: null };
    }
    if (table === "admin_low_stock" || table === "admin_shopping_list") {
      const source: Array<{ name: string; id: string }> =
        table === "admin_low_stock" ? backend.lowStock : backend.shopping;
      const rows = [...source].sort(
        (a, b) => cmp(a.name, b.name) || cmp(a.id, b.id),
      );
      const { limit, offset } = parseRange(q);
      if (offset > 0 && offset >= rows.length)
        return { status: 416, body: { code: "PGRST103" } };
      return { status: 200, body: rows.slice(offset, offset + limit) };
    }
    if (table === "purchase_submissions") {
      if (q.has("item_id"))
        return readTable(
          backend.tables.purchase_submissions,
          q,
          call.headers.Prefer,
        );
      const id = q.get("id");
      if (id !== null) {
        const row = backend.records.get(`purchase_submissions:${id.slice(3)}`);
        return { status: 200, body: row ? [row] : [] };
      }
      const pending = backend.submissions
        .filter((s) => (s.status ?? "pending") === "pending")
        .sort((a, b) => cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
      const { limit } = parseRange(q);
      const rows = pending.slice(0, limit);
      return {
        status: rows.length < pending.length ? 206 : 200,
        headers: {
          "Content-Range":
            pending.length === 0
              ? "*/0"
              : `0-${rows.length - 1}/${pending.length}`,
        },
        body: rows.map((r) => {
          const copy: Record<string, unknown> = { ...r };
          delete copy.status;
          return copy;
        }),
      };
    }
    if (table === "flags") {
      if (q.get("select") === "reference_id,details") {
        const inList = (q.get("reference_id") ?? "")
          .replace(/^in\.\(|\)$/g, "")
          .split(",");
        return {
          status: 200,
          body: backend.flags
            .filter(
              (f) =>
                f.type === "photo_suspect" &&
                f.status === "open" &&
                inList.includes(f.reference_id),
            )
            .map((f) => ({ reference_id: f.reference_id, details: f.details })),
        };
      }
      const idFilter = q.get("id");
      let rows = backend.flags;
      if (idFilter !== null)
        rows = rows.filter((f) => f.id === idFilter.slice(3));
      const status = q.get("status")?.slice(3);
      if (status) rows = rows.filter((f) => f.status === status);
      const type = q.get("type")?.slice(3);
      if (type) rows = rows.filter((f) => f.type === type);
      const key = status === "resolved" ? "resolved_at" : "created_at";
      rows = [...rows].sort(
        (a, b) =>
          cmp(String(b[key] ?? ""), String(a[key] ?? "")) || cmp(b.id, a.id),
      );
      const { limit, offset } = parseRange(q);
      if (offset > 0 && offset >= rows.length)
        return { status: 416, body: { code: "PGRST103" } };
      return { status: 200, body: rows.slice(offset, offset + limit) };
    }
    if (table in backend.tables && !(table === "refunds" && q.has("id"))) {
      const rows = backend.tables[table as keyof Backend["tables"]];
      if (call.method === "GET") return readTable(rows, q, call.headers.Prefer);
      backend.writes.push({
        method: call.method,
        table,
        body: (call.body ?? {}) as Record<string, unknown>,
      });
      if (table === "items") return writeItem(call, q);
      return { status: 405, body: { code: "42501" } };
    }
    // sale_lines, refunds, shifts: a record by id
    const id = q.get("id")?.slice(3) ?? "";
    const row = backend.records.get(`${table}:${id}`);
    return { status: 200, body: row ? [row] : [] };
  };
  fake.on("rest", async (call) => (await overridden(call)) ?? answerRest(call));

  const answerSign = (call: Call): Answer => {
    const path = decodeURIComponent(
      call.url.split("/storage/v1/object/sign/")[1] ?? "",
    );
    backend.signs.push(path);
    return {
      status: 200,
      body: {
        signedURL: `/object/sign/${path}?token=SIGNED-TOKEN-${backend.signs.length}`,
      },
    };
  };
  fake.on("sign", async (call) => (await overridden(call)) ?? answerSign(call));

  fake.on(
    "function",
    async (call) => (await overridden(call)) ?? answerFunction(call),
  );

  type Handler = (
    request: Request,
    ctx: { params: Promise<{ id: string }> },
  ) => Response | Promise<Response>;
  function dispatch(url: URL, method: string): Handler | null {
    const p = url.pathname;
    if (p === "/api/admin/approvals" && method === "GET")
      return () => approvalsRoute();
    if (p === "/api/admin/approvals/action" && method === "POST")
      return (r) => actionRoute(r);
    if (p === "/api/admin/photo" && method === "POST")
      return (r) => photoRoute(r);
    if (p === "/api/admin/stock/low" && method === "GET")
      return () => lowStockRoute();
    if (p === "/api/admin/stock/shopping" && method === "GET")
      return () => shoppingRoute();
    if (p === "/api/admin/items" && method === "GET")
      return (r) => itemsRoute(r);
    if (p === "/api/admin/items" && method === "POST")
      return (r) => itemCreateRoute(r);
    if (p === "/api/admin/items/lookup" && method === "GET")
      return (r) => lookupRoute(r);
    if (p === "/api/admin/batches/adjust" && method === "POST")
      return (r) => adjustRoute(r);
    if (p === "/api/admin/items/merge" && method === "POST")
      return (r) => mergeRoute(r);
    const itemSub = /^\/api\/admin\/items\/([^/]+)(\/.*)?$/.exec(p);
    if (itemSub) {
      const sub = itemSub[2] ?? "";
      if (sub === "" && method === "GET")
        return (r, ctx) => itemOneRoute(r, ctx);
      if (sub === "" && method === "PATCH")
        return (r, ctx) => itemPatchRoute(r, ctx);
      if (sub === "/merge-preview" && method === "GET")
        return (r, ctx) => mergePreviewRoute(r, ctx);
      if (sub === "/stock" && method === "GET")
        return (r, ctx) => itemStockRoute(r, ctx);
      if (sub === "/batches" && method === "GET")
        return (r, ctx) => batchesRoute(r, ctx);
      if (sub === "/batches/oldest" && method === "GET")
        return (r, ctx) => oldestRoute(r, ctx);
    }
    if (p === "/api/admin/shifts" && method === "GET")
      return (r) => shiftsRoute(r);
    if (p === "/api/admin/shifts/cashiers" && method === "GET")
      return () => cashiersRoute();
    const shiftSub = /^\/api\/admin\/shifts\/([^/]+)(\/.*)?$/.exec(p);
    if (shiftSub && method === "GET") {
      const sub = shiftSub[2] ?? "";
      if (sub === "") return (r, ctx) => shiftOneRoute(r, ctx);
      if (sub === "/sales") return (r, ctx) => shiftSalesRoute(r, ctx);
      if (sub === "/refunds") return (r, ctx) => shiftRefundsRoute(r, ctx);
    }
    if (p === "/api/admin/users" && method === "GET") return () => usersRoute();
    if (p === "/api/admin/users" && method === "POST")
      return (r) => usersActionRoute(r);
    if (p === "/api/admin/audit" && method === "GET")
      return (r) => auditRoute(r);
    const auditOne = /^\/api\/admin\/audit\/([^/]+)$/.exec(p);
    if (auditOne && method === "GET") return (r, ctx) => auditOneRoute(r, ctx);
    if (p === "/api/admin/reports" && method === "GET")
      return (r) => reportsRoute(r);
    if (p === "/api/admin/flags" && method === "GET")
      return (r) => flagsRoute(r);
    const resolve = /^\/api\/admin\/flags\/([^/]+)\/resolve$/.exec(p);
    if (resolve && method === "POST") return (r, ctx) => resolveRoute(r, ctx);
    const one = /^\/api\/admin\/flags\/([^/]+)$/.exec(p);
    if (one && method === "GET") return (r, ctx) => flagRoute(r, ctx);
    return null;
  }

  // The browser's fetch: `/api/admin/...` goes to the route handlers, the rest to the fake
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const raw = String(input);
      if (!raw.startsWith("/api/admin/"))
        return supabaseFetch(input as string, init);
      const method = init.method ?? "GET";
      backend.apiCalls.push(`${method} ${raw}`);
      const url = new URL(raw, "http://app.test");
      const handler = dispatch(url, method);
      if (!handler) return new Response("not found", { status: 404 });
      const id = url.pathname.split("/")[4] ?? "";
      const request = new Request(url, {
        method,
        headers: init.headers as HeadersInit,
        body: init.body as BodyInit | undefined,
      });
      return handler(request, { params: Promise.resolve({ id }) });
    }),
  );
  return backend;
}
