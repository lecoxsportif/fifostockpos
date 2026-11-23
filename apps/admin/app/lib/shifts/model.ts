import { badResponse } from "../data/types";
import { formatDateTime } from "../approvals/format";
import {
  asObject,
  count,
  methodLabel,
  money,
  UNAVAILABLE,
  varianceText,
} from "../flags/summary";

/** The dates of a valid filter, as `YYYY-MM-DD`; null means no bound. */
export interface ShiftFilters {
  cashierId: string | null;
  from: string | null;
  to: string | null;
}

export const NO_FILTERS: ShiftFilters = {
  cashierId: null,
  from: null,
  to: null,
};

export const SHIFT_SELECT =
  "id,cashier_id,opened_at,closed_at,opening_float,expected_cash,counted_cash," +
  "cash_variance,card_total,mobile_money_total,recalculated_at";

/** Ghana time is UTC+0 all year, so a day is 00:00 to 24:00 UTC. */
const dayStart = (d: string) => `${d}T00:00:00Z`;
function dayAfter(d: string): string {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return `${new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10)}T00:00:00Z`;
}

/** The `admin_shifts` view, never the `shifts` table (no API role can read it). */
export function shiftsBase(f: ShiftFilters): string {
  let p = `admin_shifts?select=${SHIFT_SELECT}`;
  if (f.cashierId !== null)
    p += `&cashier_id=eq.${encodeURIComponent(f.cashierId)}`;
  if (f.from !== null) p += `&opened_at=gte.${dayStart(f.from)}`;
  if (f.to !== null) p += `&opened_at=lt.${dayAfter(f.to)}`;
  return p;
}

export const shiftPath = (id: string) =>
  `admin_shifts?select=${SHIFT_SELECT}&id=eq.${encodeURIComponent(id)}`;

export const CASHIERS_PATH =
  "profiles?select=id&role=eq.cashier&order=created_at.asc,id.asc";

/** The cashier's next shift: later opened time, or the same time and a larger id. */
export const nextShiftPath = (
  cashierId: string,
  openedAt: string,
  id: string,
) => {
  const t = encodeURIComponent(openedAt);
  return (
    `admin_shifts?select=id,opened_at&cashier_id=eq.${encodeURIComponent(cashierId)}` +
    `&or=(opened_at.gt.${t},and(opened_at.eq.${t},id.gt.${encodeURIComponent(id)}))` +
    "&order=opened_at.asc,id.asc&limit=1"
  );
};

/** The sales of a shift; the order and page are added by `pagedRead`. */
export const salesBase = (shiftId: string) =>
  "sales?select=id,device_time,payment_method,payment_reference," +
  "sale_lines(id,quantity,charged_unit_price,items(name))" +
  `&shift_id=eq.${encodeURIComponent(shiftId)}`;

/** The refunds of a shift by the `shift_totals` rule (#15); `until` null: no later shift. */
export const refundsBase = (
  cashierId: string,
  from: string,
  until: string | null,
) =>
  "refunds?select=id,device_time,quantity,refund_method,reason," +
  "sale_lines(charged_unit_price,items(name))" +
  `&cashier_id=eq.${encodeURIComponent(cashierId)}` +
  `&device_time=gte.${encodeURIComponent(from)}` +
  (until === null ? "" : `&device_time=lt.${encodeURIComponent(until)}`);

export const cashierLabel = (id: string) => `Cashier ${id.slice(0, 8)}`;

const bad = badResponse;

/** The array of an answer; anything else is `bad_response`. */
export function parseArray(body: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw bad();
  }
  if (!Array.isArray(parsed)) throw bad();
  return parsed;
}

/** A row of an answer. Values are read only through the functions below. */
export interface Raw {
  /** The id when it is a string, else null. */
  id: string | null;
  data: Record<string, unknown>;
}

export const toRaw = (v: unknown): Raw => {
  const data = asObject(v) ?? {};
  return { id: typeof data.id === "string" ? data.id : null, data };
};

export const parseRows = (body: string): Raw[] => parseArray(body).map(toRaw);

export const parseCashiers = (body: string): string[] =>
  parseRows(body).flatMap((r) => (r.id === null ? [] : [r.id]));

/** `16 Nov 2026, 14:05`, or `Details unavailable` for a missing or malformed time. */
export function when(v: unknown): string {
  if (typeof v !== "string") return UNAVAILABLE;
  const s = formatDateTime(v);
  return s === "time unknown" ? UNAVAILABLE : s;
}

export const cash = (v: unknown) => money(v) ?? UNAVAILABLE;

export const text = (v: unknown) =>
  typeof v === "string" && v !== "" ? v : UNAVAILABLE;

export const quantity = (v: unknown) => {
  const n = count(v);
  return n === null ? UNAVAILABLE : String(n);
};

/** PostgREST sends an embedded to-one row as an object; accept a one-item array too. */
export function one(v: unknown): Record<string, unknown> | null {
  return Array.isArray(v) ? asObject(v[0]) : asObject(v);
}

export interface ShiftView {
  cashier: string;
  opened: string;
  open: boolean;
  closed: string;
  openingFloat: string;
  expectedCash: string;
  countedCash: string;
  variance: string;
  /** A closed shift with a non-zero variance. */
  flagged: boolean;
  cardTotal: string;
  mobileMoneyTotal: string;
  updatedAfterClose: boolean;
}

export function shiftView(d: Record<string, unknown>): ShiftView {
  const v = d.cash_variance;
  const known = typeof v === "number" && Number.isSafeInteger(v);
  const variance = known && v === 0 ? "No variance" : varianceText(v);
  return {
    cashier:
      typeof d.cashier_id === "string" && d.cashier_id !== ""
        ? cashierLabel(d.cashier_id)
        : UNAVAILABLE,
    opened: when(d.opened_at),
    open: d.closed_at === null,
    closed: when(d.closed_at),
    openingFloat: cash(d.opening_float),
    expectedCash: cash(d.expected_cash),
    countedCash: cash(d.counted_cash),
    variance: variance ?? UNAVAILABLE,
    flagged: known && v !== 0,
    cardTotal: cash(d.card_total),
    mobileMoneyTotal: cash(d.mobile_money_total),
    updatedAfterClose:
      typeof d.recalculated_at === "string" && d.recalculated_at !== "",
  };
}

export interface SaleView {
  key: string;
  time: string;
  method: string;
  reference: string | null;
  /** null: the lines have not synced yet. */
  lines: string[] | null;
}

export function saleView(r: Raw, index: number): SaleView {
  const d = r.data;
  const lines = Array.isArray(d.sale_lines) ? d.sale_lines : [];
  const ref = d.payment_reference;
  return {
    key: r.id ?? `row-${index}`,
    time: when(d.device_time),
    method: methodLabel(d.payment_method) ?? UNAVAILABLE,
    reference: typeof ref === "string" && ref !== "" ? ref : null,
    lines:
      lines.length === 0
        ? null
        : lines.map((l) => {
            const line = asObject(l) ?? {};
            const q = count(line.quantity);
            const unit = money(line.charged_unit_price);
            const total =
              q === null || unit === null
                ? null
                : money(q * (line.charged_unit_price as number));
            return (
              `${text(one(line.items)?.name)} x ${q === null ? UNAVAILABLE : q}` +
              ` at ${unit ?? UNAVAILABLE} = ${total ?? UNAVAILABLE}`
            );
          }),
  };
}

export interface RefundView {
  key: string;
  time: string;
  item: string;
  quantity: string;
  method: string;
  reason: string;
  value: string;
}

export function refundView(r: Raw, index: number): RefundView {
  const d = r.data;
  const line = one(d.sale_lines);
  const q = count(d.quantity);
  const price = line?.charged_unit_price;
  const value =
    q === null || typeof price !== "number" ? null : money(q * price);
  return {
    key: r.id ?? `row-${index}`,
    time: when(d.device_time),
    item: text(one(line?.items)?.name),
    quantity: quantity(d.quantity),
    method: methodLabel(d.refund_method) ?? UNAVAILABLE,
    reason: text(d.reason),
    value: value ?? UNAVAILABLE,
  };
}
